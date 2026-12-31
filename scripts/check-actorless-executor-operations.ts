#!/usr/bin/env bun
/**
 * Fails when an operation an actorless run can reach demands a human subject.
 *
 * A workflow executes under a `Principal`, and several triggers have no person
 * behind them: a schedule, the public API, a webhook carrying no external subject.
 * Those runs still hold real authority — `workspace-authorization.ts` admits an
 * actorless executor delegation whose current workflow is a deployment — so they
 * are authorized callers with no `subjectUserId`. Any use case they can reach that
 * calls `requirePrincipalSubjectUserId` therefore throws, and because
 * `PrincipalSubjectUserRequiredError` is not an `OrchestrationError` it surfaces as
 * an opaque 500 rather than anything a workflow author can act on.
 *
 * That is not hypothetical: the Logs detail tools broke for every scheduled run
 * this way, and the failure reached production because nothing connected "this
 * operation admits `delegatedServices: ['executor']`" to "this use case requires a
 * person". This audit connects them.
 *
 * A subject is genuinely required often enough that the rule is an annotation, not
 * a ban. Write `// actorless-unsupported: <reason>` above the call to declare that
 * the operation has no meaning without a person — the annotation turns a silent
 * 500 into a documented gap that a reviewer can weigh.
 *
 * ## What this cannot see
 *
 * A helper that names no operation is checked only inside the feature directory that declares an
 * executor-admitting one. A use case that calls a helper elsewhere is not followed into it.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareStrings } from '@sim/utils/string'
import ts from '@typescript/typescript6'
import {
  type Bound,
  findDeclaration,
  listUseCasesOf,
  loadModule,
  memberOf,
  NO_BINDINGS,
  resolveValue,
  sourceFiles,
} from './check-audit-coverage'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '..')
const SCAN_ROOTS = ['apps/sim/lib', 'apps/sim/app', 'apps/sim/ee']
const REQUIRE_CALL = 'requirePrincipalSubjectUserId('
const ANNOTATION = 'actorless-unsupported:'
const MAX_ANNOTATION_LOOKBACK = 3

/**
 * `apps/sim/lib/internal/**` and an enterprise feature's `apps/sim/ee/<feature>/internal/**`
 * are the in-process tool surface: every handler under them mints an executor delegation, so
 * their modules are executor-reachable whether or not they bind a named operation.
 */
const EXECUTOR_SURFACE_PATH = /^apps\/sim\/(?:lib|ee\/[^/]+)\/internal\//

/** How the file was shown to be reachable by an actorless run. */
type Reachability = 'internal-surface' | 'declared-operation' | 'unproven'

interface SubjectRequirement {
  line: number
  reason: 'unannotated' | 'empty-reason' | 'unreadable-operation'
}

export interface ActorlessFinding extends SubjectRequirement {
  file: string
  reachability?: Reachability
  /** The executor-admitting operations the file names. */
  operations: string[]
}

/** An operation a module names, and whether its policy admits an executor delegation. */
export interface NamedOperation {
  id: string
  executor: boolean
}

/** The shared definers only validate the policy they are given, so they never add a service to it. */
const CORE_DEFINERS = join(ROOT, 'apps/sim/lib/core/application/')

/**
 * Whether an operation's definition names the `executor` service in a list, anywhere in the
 * expression or in what it refers to: a spread policy, a factory's body or its arguments, or an
 * imported constant. Reads lists rather than one field because a definer may take the services
 * under another name (`organizationDelegatedServices`).
 */
function admitsExecutor(operation: Bound): boolean {
  const seen = new Set<ts.Node>()
  const visit = ({ file, node, env }: Bound): boolean => {
    if (seen.has(node)) return false
    seen.add(node)
    const at = (child: ts.Node): Bound => ({ file, node: child, env })
    if (ts.isIdentifier(node)) {
      const found = findDeclaration(file, node.text)
      const target = env.get(node.text) ?? (found && { ...found, env: NO_BINDINGS })
      return Boolean(target && !target.file.startsWith(CORE_DEFINERS) && visit(target))
    }
    if (ts.isPropertyAccessExpression(node)) {
      return visit(resolveValue(at(node)) ?? at(node.expression))
    }
    if (ts.isPropertyAssignment(node)) return visit(at(node.initializer))
    /** What a condition tests is not what the policy admits. */
    if (ts.isConditionalExpression(node)) {
      return visit(at(node.whenTrue)) || visit(at(node.whenFalse))
    }
    if (
      ts.isArrayLiteralExpression(node) &&
      node.elements.some((element) => isExecutor(at(element)))
    )
      return true
    return Boolean(ts.forEachChild(node, (child) => visit(at(child)) || undefined))
  }
  return visit(operation)
}

function isExecutor(service: Bound): boolean {
  const value = resolveValue(service)?.node
  return Boolean(value && ts.isStringLiteralLike(value) && value.text === 'executor')
}

/** The operation an expression stands for: a definition call, a name, a member, or a use case's. */
function operationOf(expression: Bound): NamedOperation | undefined {
  const value = resolveValue(expression)
  if (!value || !(ts.isCallExpression(value.node) || ts.isObjectLiteralExpression(value.node))) {
    return undefined
  }
  const id = memberOf(value, 'id')?.node
  if (!id || !(ts.isStringLiteralLike(id) || ts.isTemplateExpression(id))) return undefined
  if (!['principalKinds', 'delegatedServices', 'capability'].some((name) => memberOf(value, name)))
    return undefined
  return {
    id: ts.isStringLiteralLike(id) ? id.text : id.getText(),
    executor: admitsExecutor(value),
  }
}

/**
 * The operations a module defines, however deeply nested, and with `references` also those it binds
 * to a use case or refers to through its imports. A type that names an operation does not run it.
 */
export function namedOperations(
  file: string,
  { references }: { references: boolean }
): NamedOperation[] {
  const named = new Map<string, NamedOperation>()
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return
    const defines = ts.isCallExpression(node) || ts.isObjectLiteralExpression(node)
    const refers = ts.isPropertyAccessExpression(node) || ts.isIdentifier(node)
    if (defines || (references && refers)) {
      const operation = operationOf({ file, node, env: NO_BINDINGS })
      if (operation) {
        /** Two forms of one operation share an id; either admitting the executor is enough. */
        const executor = operation.executor || named.get(operation.id)?.executor === true
        named.set(operation.id, { id: operation.id, executor })
        return
      }
    }
    /** A property's name is not a reference, so only its value is read. */
    if (ts.isPropertyAccessExpression(node)) visit(node.expression)
    else if (ts.isPropertyAssignment(node)) visit(node.initializer)
    else ts.forEachChild(node, visit)
  }
  visit(loadModule(file).source)
  return [...named.values()].sort((a, b) => compareStrings(a.id, b.id))
}

/** Lines of the use cases whose operation this script cannot read, so cannot clear. */
function unreadableUseCases(file: string): number[] {
  const { source } = loadModule(file)
  return listUseCasesOf(file)
    .filter(({ operation }) => !operation || !operationOf(operation))
    .map(({ node }) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
}

/**
 * Flags `requirePrincipalSubjectUserId` calls that are not declared actorless-unsupported.
 * Mirrors the placement rule the boundary annotations use: the annotation must sit in one
 * of the preceding comment lines, so extra context above it is fine.
 */
export function auditSubjectRequirements(source: string): SubjectRequirement[] {
  const findings: SubjectRequirement[] = []
  const lines = source.split('\n')

  for (const [index, line] of lines.entries()) {
    if (!line.includes(REQUIRE_CALL)) continue

    let annotation: string | undefined
    for (let back = index - 1; back >= 0 && back >= index - MAX_ANNOTATION_LOOKBACK; back--) {
      const candidate = lines[back].trim()
      if (candidate === '') continue
      if (!candidate.startsWith('//') && !candidate.startsWith('*')) break
      const found = candidate.indexOf(ANNOTATION)
      if (found !== -1) {
        annotation = candidate.slice(found + ANNOTATION.length).trim()
        break
      }
    }

    if (annotation === undefined) {
      findings.push({ line: index + 1, reason: 'unannotated' })
    } else if (annotation === '') {
      findings.push({ line: index + 1, reason: 'empty-reason' })
    }
  }

  return findings
}

/** The feature directory a module belongs to: what holds its `application/`, or its own folder. */
function domainOf(relativePath: string): string {
  const [domain, ...rest] = relativePath.split('/application/')
  return rest.length > 0 ? domain : dirname(relativePath)
}

/**
 * Findings over a set of modules whose paths are taken relative to `root`.
 *
 * A module that names no operation takes one as an argument, or is a helper of use cases that do,
 * so nothing in it proves the executor cannot reach it. It fails closed when its feature directory
 * declares an operation the executor may run, whichever file under `application/` declares it.
 */
export function auditModules(
  files: readonly string[],
  root: string
): { findings: ActorlessFinding[]; executorOperations: Set<string>; auditedFiles: number } {
  const executorOperations = new Set<string>()
  const executorDomains = new Set<string>()
  for (const file of files) {
    if (!/\bdefine\w*Operation\b/.test(readFileSync(file, 'utf8'))) continue
    const admitting = namedOperations(file, { references: false }).filter(
      ({ executor }) => executor
    )
    for (const { id } of admitting) executorOperations.add(id)
    if (admitting.length > 0) executorDomains.add(domainOf(relative(root, file)))
  }

  const findings: ActorlessFinding[] = []
  let auditedFiles = 0
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    if (!source.includes(REQUIRE_CALL)) continue

    const relativePath = relative(root, file)
    for (const line of unreadableUseCases(file)) {
      findings.push({ file: relativePath, line, reason: 'unreadable-operation', operations: [] })
    }
    const operations = namedOperations(file, { references: true })
    const reachable = operations.filter(({ executor }) => executor).map(({ id }) => id)
    const reachability: Reachability | undefined = EXECUTOR_SURFACE_PATH.test(relativePath)
      ? 'internal-surface'
      : reachable.length > 0
        ? 'declared-operation'
        : operations.length === 0 &&
            [...executorDomains].some((domain) => relativePath.startsWith(`${domain}/`))
          ? 'unproven'
          : undefined
    if (!reachability) continue

    auditedFiles++
    for (const requirement of auditSubjectRequirements(source)) {
      findings.push({ file: relativePath, ...requirement, reachability, operations: reachable })
    }
  }
  return { findings, executorOperations, auditedFiles }
}

function main(): void {
  const { findings, executorOperations, auditedFiles } = auditModules(
    SCAN_ROOTS.flatMap((directory) => sourceFiles(join(ROOT, directory))),
    ROOT
  )

  if (executorOperations.size === 0) {
    console.error(
      '✗ read no executor-admitting operation: they are written in a form this script no longer parses'
    )
    process.exit(1)
  }

  if (findings.length > 0) {
    console.error(
      'Operations an actorless run can reach must not silently require a human subject:'
    )
    for (const finding of findings) {
      const via =
        finding.reachability === 'internal-surface'
          ? 'in-process tool surface'
          : finding.reachability === 'unproven'
            ? 'shared use case in a domain with executor-admitting operations'
            : `reachable via ${finding.operations.join(', ')}`
      const problem =
        finding.reason === 'unreadable-operation'
          ? 'cannot tell which operation this use case runs; name it directly (`operation: xOperations.member`)'
          : finding.reason === 'empty-reason'
            ? `${ANNOTATION} needs a reason`
            : `unannotated requirePrincipalSubjectUserId (${via})`
      console.error(`  ${finding.file}:${finding.line}  ${problem}`)
    }
    console.error(
      `\nA scheduled, public-API, or subject-less webhook run reaches these with no user, and` +
        `\n\`requirePrincipalSubjectUserId\` throws a 500 there rather than anything actionable.` +
        `\nEither resolve the user optionally (\`resolvePrincipalSubjectUserId\`) when it is only` +
        `\nattribution, or declare the gap with \`// ${ANNOTATION} <reason>\` above the call.`
    )
    process.exit(1)
  }

  console.log(
    `✓ no undeclared human-subject requirements on actorless-reachable operations ` +
      `(${executorOperations.size} executor-admitting operations, ${auditedFiles} files audited)`
  )
}

if (import.meta.main) main()
