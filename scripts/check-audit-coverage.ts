#!/usr/bin/env bun
/**
 * Fails when something that changes state leaves no audit entry behind.
 *
 * `projectAudit` is optional on every use-case factory and skipped in silence when absent, so a new
 * write operation ships unaudited and nothing says so. This audit asserts:
 *
 * 1. Every use case of a write operation records an entry, or is exempt.
 * 2. Every POST, PUT, PATCH, or DELETE route export under `app/api` enters a use case (which 1
 *    covers) or records an entry itself.
 * 3. Every `AuditAction` is named by code that records it, except {@link RETIRED_ACTIONS}, which
 *    nothing may record again.
 * 4. The copy of `AuditAction` and `AuditResourceType` in `@sim/testing` matches `@sim/audit`.
 *
 * ## What counts as a write
 *
 * The first of these the operation declares decides ({@link isWriteOperation}): `mutates: true` is a
 * write; `access` other than `read` is a write; an `oauthScope` of `api:write` is a write and any
 * other a read; a SCIM `scope` ending in `:write` is a write; a `minimumRole` of `read` is a read,
 * because `WorkspaceOperation.mutates` requires a mutation at that role to say so. An operation that
 * declares none of these is a write unless its id ends in a reading verb ({@link READING_ID}).
 *
 * ## What counts as recording
 *
 * A `projectAudit` member, a call to a `recordAudit*` function of `@sim/audit`, the `audit` helper of
 * `defineAdminUseCase`, or a same-app function that reaches one of those within {@link MAX_HOPS}
 * references. A function whose only actions are {@link INCIDENTAL_ACTIONS} does not count: it records
 * something other than the change.
 *
 * ## Exempting and the baseline
 *
 * Write `// audit-exempt: <reason>` directly above the operation's declaration, the use case, or the
 * route export when an entry would be noise. Use cases and routes that were unaudited when this audit
 * arrived are listed in `scripts/audit-coverage-baseline.json`, which only shrinks: a new entry fails,
 * and so does one that is fixed, until `--update` removes it. Never add one by hand.
 *
 * ## What this cannot see
 *
 * - Whether the entry is right, or recorded on every path. One branch that records covers them all.
 * - A read operation whose use case writes, or a write behind a route that also enters a use case.
 * - A function that authorizes a write itself and is not exported; its exported callers are checked only
 *   when they are use cases.
 * - Recording through a method call on an instance, or in a package other than `@sim/audit`.
 * - Background jobs, webhooks handled outside a route's own graph, and the realtime server.
 *
 * Run: `bun run check:audit-coverage`
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'
import { resolveSpecifier } from './check-application-graph'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'scripts/audit-coverage-baseline.json')
const TYPES_FILE = path.join(ROOT, 'packages/audit/src/types.ts')
const MOCK_FILE = path.join(ROOT, 'packages/testing/src/mocks/audit.mock.ts')
const USE_CASE_ROOTS = ['apps/sim/lib', 'apps/sim/ee', 'apps/sim/executor']
const API_ROOT = 'apps/sim/app/api'
const RECORDING_ROOTS = ['apps/sim', 'apps/realtime/src', 'packages']
/** Reads recorded entries, so an action named there is not evidence that anything records it. */
const AUDIT_LOG_READERS = 'apps/sim/ee/audit-logs/lib/'

const EXEMPT_ANNOTATION = 'audit-exempt:'
/** References followed from a use case. More only reaches unrelated recorders, such as billing. */
const MAX_HOPS = 3
const MAX_RESOLUTION_DEPTH = 16

/** Actions no code records any more, kept in `AuditAction` because stored entries still carry them. */
export const RETIRED_ACTIONS: readonly string[] = [
  'CREDENTIAL_RENAMED',
  'ORG_INVITATION_CREATED',
  'ORG_INVITATION_CANCELLED',
  'SCHEDULE_CREATED',
  'SCHEDULE_DELETED',
  'WEBHOOK_CREATED',
  'WEBHOOK_DELETED',
  'WORKFLOW_RUN_LOGS_EXPORTED',
  'WORKSPACE_DUPLICATED',
]

/** Entries written on the way to a change, about something other than the change. */
const INCIDENTAL_ACTIONS = new Set([
  'ACCESS_DENIED',
  'ACCESS_EXEMPTION_USED',
  'CREDENTIAL_ACCESSED',
  'CREDENTIAL_REFRESH_FAILED',
  'OVERAGE_BILLED',
  'SECRET_PROVENANCE_UNRECORDED',
])

/**
 * Functions that queue work whose handler records the entry once the change takes effect, so a graph
 * from the caller cannot reach it.
 */
const DEFERRED_RECORDERS = new Set(['enqueueWorkflowDeploymentPreparation'])

const MUTATING_VERBS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const
const USE_CASE_FACTORY = /^define[A-Za-z]*UseCase$/
const AUTHORIZER = /^authorize[A-Za-z]*Operation$/
const READING_ID =
  /(?:^|[._-])(?:read|list|get|search|view|preview|validate|inspect|resolve|find|lookup|query|details|summary|roster|runs|names|usages|availability|workspaces)$/

const HOW_TO_FIX = {
  operation:
    'It can change something but records no audit entry. Return one from `projectAudit` in the use case\n' +
    '    (or call `recordUseCaseAuditTx` inside its transaction), with an action from @sim/audit. If a\n' +
    `    security team would never need the entry, put \`// ${EXEMPT_ANNOTATION} <reason>\` directly above the operation.`,
  route:
    'It changes something without entering a use case or recording an audit entry. Move the change into an\n' +
    '    application use case with `projectAudit` (see the migrate-application-operation skill). If it changes\n' +
    `    nothing worth recording, put \`// ${EXEMPT_ANNOTATION} <reason>\` directly above the export.`,
  unreadable:
    'This audit cannot tell which operation the use case runs, so it cannot check it. Name the operation\n' +
    '    directly (`operation: xOperations.member`), or teach scripts/check-audit-coverage.ts the form.',
} as const

interface Module {
  source: ts.SourceFile
  declarations: Map<string, ts.Node>
  imports: Map<string, { specifier: string; name: string }>
  reexports: Array<{ specifier: string | null; name?: string; as?: string }>
}

/** An expression with the file and parameter bindings its names resolve in. */
export interface Bound {
  file: string
  node: ts.Node
  env: Env
}
type Env = ReadonlyMap<string, Bound>
export const NO_BINDINGS: Env = new Map()

/** The policy fields that say whether an operation writes, each with every value it can take. */
export interface OperationPolicy {
  id: string
  mutates?: string[]
  access?: string[]
  oauthScope?: string[]
  scope?: string[]
  minimumRole?: string[]
}
const POLICY_FIELDS = ['mutates', 'access', 'oauthScope', 'scope', 'minimumRole'] as const

export interface CoverageFinding {
  kind: keyof typeof HOW_TO_FIX
  /** Baseline key: stable when a file moves or a line shifts. */
  key: string
  file: string
  line: number
}

const modules = new Map<string, Module>()

export function loadModule(file: string): Module {
  const cached = modules.get(file)
  if (cached) return cached
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const module: Module = {
    source,
    declarations: new Map(),
    imports: new Map(),
    reexports: [],
  }
  modules.set(file, module)

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause
      if (!clause || clause.isTypeOnly || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const specifier = statement.moduleSpecifier.text
      if (clause.name) module.imports.set(clause.name.text, { specifier, name: 'default' })
      if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue
      for (const element of clause.namedBindings.elements) {
        if (element.isTypeOnly) continue
        const name = (element.propertyName ?? element.name).text
        module.imports.set(element.name.text, { specifier, name })
      }
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const from = statement.moduleSpecifier
      const specifier = from && ts.isStringLiteral(from) ? from.text : null
      if (!statement.exportClause) module.reexports.push({ specifier })
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          const name = (element.propertyName ?? element.name).text
          module.reexports.push({ specifier, name, as: element.name.text })
        }
      }
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of boundNames(declaration.name)) module.declarations.set(name, declaration)
      }
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      module.declarations.set(statement.name.text, statement)
    }
  }
  collectOnDemandImports(source, module)
  return module
}

/**
 * Names bound by `const { fn } = await import('...')` anywhere in the file, which is how code loads
 * a module only when a gate passes. They count as imports, so a call reached that way is followed
 * like a static one. The map is file-wide, so a name two functions bind to different modules is
 * followed in neither: the audit reports it rather than credit one function with the other's
 * record. A top-level name of the same spelling wins.
 */
function collectOnDemandImports(source: ts.SourceFile, module: Module): void {
  const bound = new Map<string, { specifier: string; name: string } | null>()
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      ts.isAwaitExpression(node.initializer)
    ) {
      const loaded = unwrap(node.initializer.expression)
      const [argument] = ts.isCallExpression(loaded) ? loaded.arguments : []
      if (
        ts.isCallExpression(loaded) &&
        loaded.expression.kind === ts.SyntaxKind.ImportKeyword &&
        argument &&
        ts.isStringLiteral(argument)
      ) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue
          const local = element.name.text
          const property = element.propertyName
          const name = property && ts.isIdentifier(property) ? property.text : local
          const previous = bound.get(local)
          const same = previous?.specifier === argument.text && previous.name === name
          bound.set(
            local,
            previous === undefined || same ? { specifier: argument.text, name } : null
          )
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  for (const [local, target] of bound) {
    if (target && !module.declarations.has(local) && !module.imports.has(local))
      module.imports.set(local, target)
  }
}

function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text]
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : boundNames(element.name)
  )
}

/** The declaration a name refers to, through imports and barrels. */
export function findDeclaration(
  file: string,
  name: string,
  seen = new Set<string>()
): { file: string; node: ts.Node } | undefined {
  const visit = `${file}#${name}`
  if (seen.has(visit)) return undefined
  seen.add(visit)
  const module = loadModule(file)
  const node = module.declarations.get(name)
  if (node) return { file, node }
  const imported = module.imports.get(name)
  if (imported) {
    const target = resolveSpecifier(imported.specifier, file)
    return target ? findDeclaration(target, imported.name, seen) : undefined
  }
  for (const reexport of module.reexports) {
    if (reexport.as && reexport.as !== name) continue
    const target = reexport.specifier ? resolveSpecifier(reexport.specifier, file) : file
    const found = target && findDeclaration(target, reexport.name ?? name, seen)
    if (found) return found
  }
  return undefined
}

/** Strips `(x)`, `x as T`, `x satisfies T`, `x!`, and `Object.freeze(x)`. */
function unwrap(node: ts.Node): ts.Node {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return unwrap(node.expression)
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'freeze' &&
    node.arguments.length === 1
  ) {
    return unwrap(node.arguments[0])
  }
  return node
}

/** Follows names and member accesses to the expression they stand for. */
export function resolveValue({ file, node, env }: Bound, depth = 0): Bound | undefined {
  if (depth > MAX_RESOLUTION_DEPTH) return undefined
  const value = unwrap(node)
  if (ts.isIdentifier(value)) {
    const bound = env.get(value.text)
    if (bound) return resolveValue(bound, depth + 1)
    const found = findDeclaration(file, value.text)
    if (!found) return undefined
    const initializer =
      ts.isVariableDeclaration(found.node) && ts.isIdentifier(found.node.name)
        ? found.node.initializer
        : undefined
    return initializer
      ? resolveValue({ file: found.file, node: initializer, env: NO_BINDINGS }, depth + 1)
      : { ...found, env: NO_BINDINGS }
  }
  if (ts.isPropertyAccessExpression(value)) {
    return memberOf({ file, node: value.expression, env }, value.name.text, depth + 1)
  }
  return { file, node: value, env }
}

/** The value of a member of an object, of what a call returns, or of a use case's `operation`. */
export function memberOf(base: Bound, name: string, depth = 0): Bound | undefined {
  const value = resolveValue(base, depth + 1)
  if (!value) return undefined
  if (ts.isCallExpression(value.node)) {
    const operation = name === 'operation' ? operationOfUseCase(value, value.node) : undefined
    if (operation) return resolveValue(operation, depth + 1)
  }
  const object = objectOf(value, depth + 1)
  if (!object || !ts.isObjectLiteralExpression(object.node)) return undefined
  for (const property of [...object.node.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) {
      const spread = memberOf({ ...object, node: property.expression }, name, depth + 1)
      if (spread) return spread
    } else if (property.name && propertyName(property.name) === name) {
      if (ts.isPropertyAssignment(property)) {
        return resolveValue({ ...object, node: property.initializer }, depth + 1)
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        return resolveValue({ ...object, node: property.name }, depth + 1)
      }
    }
  }
  return undefined
}

function propertyName(name: ts.PropertyName): string {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : name.getText()
}

/**
 * The object literal an expression evaluates to. A call resolves through what its same-app callee
 * returns, or else through its arguments, since a definition helper returns the object it is given.
 */
function objectOf(base: Bound, depth = 0): Bound | undefined {
  if (depth > MAX_RESOLUTION_DEPTH) return undefined
  const value = resolveValue(base, depth + 1)
  if (!value) return undefined
  if (ts.isObjectLiteralExpression(value.node)) return value
  if (!ts.isCallExpression(value.node)) return undefined

  const callee = resolveValue({ ...value, node: value.node.expression }, depth + 1)
  if (callee && isFunction(callee.node)) {
    const env = bindCall(value, value.node, callee.node, callee.file)
    for (const node of returnedExpressions(callee.node)) {
      const object = objectOf({ file: callee.file, node, env }, depth + 1)
      if (object) return object
    }
  }
  for (const node of value.node.arguments) {
    const object = objectOf({ ...value, node }, depth + 1)
    if (object) return object
  }
  return undefined
}

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression

function isFunction(node: ts.Node): node is FunctionNode {
  return ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)
}

/** Runs `visit` over a function's own body, without entering functions nested in it. */
function forEachOwnNode(fn: FunctionNode, visit: (node: ts.Node) => void): void {
  const walk = (node: ts.Node) => {
    visit(node)
    if (!isFunction(node)) ts.forEachChild(node, walk)
  }
  if (fn.body) walk(fn.body)
}

function returnedExpressions(fn: FunctionNode): ts.Expression[] {
  if (fn.body && !ts.isBlock(fn.body)) return [fn.body]
  const returned: ts.Expression[] = []
  forEachOwnNode(fn, (node) => {
    if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression)
  })
  return returned
}

/** The parameters and local constants a call gives its callee's body. */
function bindCall(caller: Bound, call: ts.CallExpression, fn: FunctionNode, file: string): Env {
  const env = new Map<string, Bound>()
  fn.parameters.forEach((parameter, index) => {
    const argument = call.arguments[index]
    const bound: Bound | undefined = argument
      ? { file: caller.file, node: argument, env: caller.env }
      : parameter.initializer && { file, node: parameter.initializer, env: NO_BINDINGS }
    if (!bound) return
    if (ts.isIdentifier(parameter.name)) {
      env.set(parameter.name.text, bound)
      return
    }
    if (!ts.isObjectBindingPattern(parameter.name)) return
    for (const element of parameter.name.elements) {
      if (!ts.isIdentifier(element.name) || element.dotDotDotToken) continue
      const key = element.propertyName ? propertyName(element.propertyName) : element.name.text
      const value =
        memberOf(bound, key) ??
        (element.initializer && { file, node: element.initializer, env: NO_BINDINGS })
      if (value) env.set(element.name.text, value)
    }
  })
  const parameters = new Set(env.keys())
  forEachOwnNode(fn, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      !parameters.has(node.name.text)
    ) {
      env.set(node.name.text, { file, node: node.initializer, env })
    }
  })
  return env
}

/** Every string (or `true`) an expression can be, following a branch only when its test is known. */
function literalsOf(base: Bound | undefined): string[] | undefined {
  const value = base && resolveValue(base)
  if (!value) return undefined
  const { node } = value
  const at = (child: ts.Node) => literalsOf({ ...value, node: child })
  if (ts.isStringLiteralLike(node)) return [node.text]
  if (node.kind === ts.SyntaxKind.TrueKeyword) return ['true']
  if (ts.isBinaryExpression(node)) {
    return node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ? (at(node.left) ?? at(node.right))
      : undefined
  }
  if (!ts.isConditionalExpression(node)) return undefined
  const { condition } = node
  if (
    ts.isBinaryExpression(condition) &&
    condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
  ) {
    const left = at(condition.left)
    const right = at(condition.right)
    if (left?.length === 1 && right?.length === 1) {
      return at(left[0] === right[0] ? node.whenTrue : node.whenFalse)
    }
  }
  const whenTrue = at(node.whenTrue)
  const whenFalse = at(node.whenFalse)
  return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : undefined
}

/** An operation's policy and the nodes an exemption may sit above, or `undefined` when unreadable. */
function readPolicy(operation: Bound): { policy: OperationPolicy; declaration: Bound } | undefined {
  const declaration = resolveValue(operation)
  const object = declaration && objectOf(declaration)
  if (!declaration || !object) return undefined
  const id = literalsOf(memberOf(object, 'id')) ?? templateId(memberOf(object, 'id'))
  if (!id) return undefined
  const policy: OperationPolicy = { id: id[0] }
  for (const field of POLICY_FIELDS) {
    const values = literalsOf(memberOf(object, field))
    if (values) policy[field] = values
  }
  return { policy, declaration }
}

/** An id built from a template whose every part is a known string. */
function templateId(value: Bound | undefined): string[] | undefined {
  if (!value || !ts.isTemplateExpression(value.node)) return undefined
  let id = value.node.head.text
  for (const span of value.node.templateSpans) {
    const part = literalsOf({ ...value, node: span.expression })
    if (part?.length !== 1) return undefined
    id += part[0] + span.literal.text
  }
  return [id]
}

/** Whether an operation can change something, from what it declares. See the module comment. */
export function isWriteOperation(policy: OperationPolicy): boolean {
  if (policy.mutates) return true
  if (policy.access) return policy.access.some((access) => access !== 'read')
  if (policy.oauthScope) return policy.oauthScope.includes('api:write')
  if (policy.scope) return policy.scope.some((scope) => scope.endsWith(':write'))
  if (policy.minimumRole?.every((role) => role === 'read')) return false
  return !READING_ID.test(policy.id)
}

/** The operation a use-case factory call is given, as its first argument or that object's member. */
function operationArgument(call: Bound): Bound | undefined {
  if (!ts.isCallExpression(call.node)) return undefined
  const [first] = call.node.arguments
  if (!first) return undefined
  const argument = { ...call, node: first }
  return ts.isObjectLiteralExpression(unwrap(first)) ? memberOf(argument, 'operation') : argument
}

/** The operation of the use case a call builds, through a factory or a function that wraps one. */
function operationOfUseCase(value: Bound, call: ts.CallExpression): Bound | undefined {
  if (isNamedCall(call, USE_CASE_FACTORY)) return operationArgument(value)
  const callee = resolveValue({ ...value, node: call.expression })
  return callee && isFunction(callee.node)
    ? wrapperOperation(callee.node, call, value, callee.file)
    : undefined
}

interface Facts {
  records: boolean
  entersUseCase: boolean
  references: Set<string>
}
const factsByNode = new Map<ts.Node, Facts>()

/** Whether a node records an entry or defines a use case itself, and the names it refers to. */
function factsOf(file: string, root: ts.Node): Facts {
  const cached = factsByNode.get(root)
  if (cached) return cached
  const facts: Facts = { records: false, entersUseCase: false, references: new Set() }
  const actions = new Set<string>()
  const { imports, declarations } = loadModule(file)

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'AuditAction') {
        actions.add(node.name.text)
      }
      visit(node.expression)
      return
    }
    if (
      ts.isObjectLiteralExpression(node) &&
      objectMember(node, 'operation') &&
      objectMember(node, 'execute')
    ) {
      facts.entersUseCase = true
    }
    if (ts.isObjectLiteralElement(node) && node.name) {
      if (propertyName(node.name) === 'projectAudit') facts.records = true
      if (ts.isPropertyAssignment(node)) {
        visit(node.initializer)
        return
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const callee = node.expression.text
      if (AUTHORIZER.test(callee)) facts.entersUseCase = true
      if (callee === 'audit' && !imports.has(callee) && !declarations.has(callee)) {
        facts.records = true
      }
      if (USE_CASE_FACTORY.test(callee)) {
        facts.entersUseCase = true
        node.arguments.forEach(visit)
        return
      }
    }
    if (ts.isIdentifier(node)) {
      const imported = imports.get(node.text)
      if (imported?.specifier === '@sim/audit') {
        if (imported.name.startsWith('recordAudit')) facts.records = true
      } else if (USE_CASE_FACTORY.test(node.text)) {
        facts.entersUseCase = true
      } else if (imported || declarations.has(node.text)) {
        if (DEFERRED_RECORDERS.has(node.text)) facts.records = true
        facts.references.add(node.text)
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  if (actions.size > 0 && [...actions].every((action) => INCIDENTAL_ACTIONS.has(action))) {
    facts.records = false
  }
  factsByNode.set(root, facts)
  return facts
}

/** Whether `accepts` holds for a node or anything it refers to within {@link MAX_HOPS}. */
function reaches(file: string, root: ts.Node, accepts: (facts: Facts) => boolean): boolean {
  const seen = new Set<ts.Node>([root])
  let frontier = [{ file, node: root }]
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const next: typeof frontier = []
    for (const current of frontier) {
      const facts = factsOf(current.file, current.node)
      if (accepts(facts)) return true
      for (const name of facts.references) {
        const found = findDeclaration(current.file, name)
        if (!found || seen.has(found.node) || isRouteMachinery(found.file)) continue
        seen.add(found.node)
        next.push(found)
      }
    }
    frontier = next
  }
  return false
}

/** Route builders and the refusal recorder are shared by every caller, so they are evidence of none. */
function isRouteMachinery(file: string): boolean {
  return /\/lib\/(?:api\/server\/|core\/utils\/with-route-handler|core\/application\/refusal-audit)/.test(
    file
  )
}

/** Whether a comment block directly above the node's statement or member gives an exemption reason. */
function isExempt({ file, node }: { file: string; node: ts.Node }): boolean {
  const { source } = loadModule(file)
  for (let current = node; !ts.isSourceFile(current); current = current.parent) {
    const comments = ts.getLeadingCommentRanges(source.text, current.getFullStart()) ?? []
    for (const { pos, end } of comments) {
      const text = source.text.slice(pos, end).replace(/\*\/$/, '')
      const at = text.indexOf(EXEMPT_ANNOTATION)
      if (at !== -1 && text.slice(at + EXEMPT_ANNOTATION.length).trim()) return true
    }
    if (ts.isStatement(current) || ts.isObjectLiteralElement(current)) return false
  }
  return false
}

interface UseCase {
  file: string
  name: string
  /** What must record: the definition, or the function that authorizes the operation. */
  node: ts.Node
  /** The wrapper a definition was built by, which may record on its behalf. */
  wrapper?: { file: string; node: ts.Node }
  operation: Bound | undefined
}

/** The operation a wrapper builds its use case from, given one call of the wrapper. */
function wrapperOperation(
  fn: FunctionNode,
  call: ts.CallExpression,
  caller: Bound,
  file: string
): Bound | undefined {
  const node = returnedExpressions(fn).map(builtOperation).find(Boolean)
  return node && { file, node, env: bindCall(caller, call, fn, file) }
}

function isNamedCall(node: ts.CallExpression, name: RegExp): boolean {
  return ts.isIdentifier(node.expression) && name.test(node.expression.text)
}

function isExported(declaration: ts.Node): boolean {
  const statement = ts.findAncestor(declaration, ts.isStatement)
  return Boolean(
    statement &&
    ts.canHaveModifiers(statement) &&
    ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
}

function objectMember(node: ts.ObjectLiteralExpression, name: string): ts.Node | undefined {
  const member = node.properties.find((entry) => entry.name && propertyName(entry.name) === name)
  if (!member) return undefined
  return ts.isPropertyAssignment(member) ? member.initializer : member.name
}

/** Every use case a module defines: a factory call, a hand-written one, or an authorizing function. */
export function listUseCasesOf(file: string): UseCase[] {
  const useCases: UseCase[] = []
  const { declarations } = loadModule(file)
  for (const [name, declaration] of declarations) {
    if (USE_CASE_FACTORY.test(name) || AUTHORIZER.test(name)) continue
    const here = (node: ts.Node): Bound => ({ file, node, env: NO_BINDINGS })
    const visit = (node: ts.Node, label: string): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        if (isNamedCall(node, USE_CASE_FACTORY)) {
          const operation = operationArgument(here(node))
          useCases.push({ file, name: label, node, operation })
          return
        }
        if (isNamedCall(node, AUTHORIZER) && isExported(declaration)) {
          const operation = node.arguments
            .map((argument) =>
              ts.isObjectLiteralExpression(argument)
                ? memberOf(here(argument), 'operation')
                : here(argument)
            )
            .find((argument) => argument && readPolicy(argument))
          if (operation) useCases.push({ file, name, node: declaration, operation })
        }
        const callee = findDeclaration(file, node.expression.text)
        const fn =
          callee && ts.isVariableDeclaration(callee.node) ? callee.node.initializer : callee?.node
        if (callee && fn && isFunction(fn) && buildsUseCase(fn)) {
          const operation = wrapperOperation(fn, node, here(node), callee.file)
          useCases.push({ file, name: label, node, wrapper: callee, operation })
          return
        }
      }
      if (ts.isObjectLiteralExpression(node) && objectMember(node, 'execute')) {
        const operation = objectMember(node, 'operation')
        if (operation) {
          useCases.push({ file, name: label, node, operation: here(operation) })
          return
        }
      }
      const childLabel =
        ts.isPropertyAssignment(node) && node.name ? `${name}.${propertyName(node.name)}` : label
      ts.forEachChild(node, (child) => visit(child, childLabel))
    }
    const wrapped = ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration
    if (wrapped && isFunction(wrapped) && buildsUseCase(wrapped)) continue
    visit(declaration, name)
  }
  return useCases
}

/** The `operation` a returned factory call or hand-written use case is built from. */
function builtOperation(returned: ts.Expression): ts.Node | undefined {
  const value = unwrap(returned)
  if (ts.isObjectLiteralExpression(value)) {
    return objectMember(value, 'execute') && objectMember(value, 'operation')
  }
  if (!ts.isCallExpression(value) || !isNamedCall(value, USE_CASE_FACTORY)) return undefined
  const first = value.arguments.at(0)
  return first && ts.isObjectLiteralExpression(first) ? objectMember(first, 'operation') : first
}

/** Whether a function returns a use case built from an operation it is given as a parameter. */
function buildsUseCase(fn: FunctionNode): boolean {
  const parameters = new Set(fn.parameters.flatMap((parameter) => boundNames(parameter.name)))
  return returnedExpressions(fn).some((returned) => {
    const operation = builtOperation(returned)
    return Boolean(operation && ts.isIdentifier(operation) && parameters.has(operation.text))
  })
}

function finding(kind: CoverageFinding['kind'], key: string, file: string, node: ts.Node) {
  const { source } = loadModule(file)
  const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  return { kind, key, file: path.relative(ROOT, file), line }
}

/** Assertion 1 over a set of modules. */
export function auditUseCases(files: readonly string[]): {
  findings: CoverageFinding[]
  writes: number
} {
  const findings = new Map<string, CoverageFinding>()
  let writes = 0
  for (const file of files) {
    for (const useCase of listUseCasesOf(file)) {
      const read = useCase.operation && readPolicy(useCase.operation)
      if (!read) {
        const key = `unreadable ${useCase.name}`
        if (!isExempt(useCase)) findings.set(key, finding('unreadable', key, file, useCase.node))
        continue
      }
      if (!isWriteOperation(read.policy)) continue
      writes++
      const recorded = [useCase, useCase.wrapper].some(
        (unit) => unit && reaches(unit.file, unit.node, (facts) => facts.records)
      )
      if (recorded || isExempt(useCase) || isExempt(read.declaration)) continue
      const key = `${read.policy.id} ${useCase.name}`
      findings.set(key, finding('operation', key, file, useCase.node))
    }
  }
  return { findings: [...findings.values()], writes }
}

/** Assertion 2 over a set of route modules. */
export function auditRoutes(files: readonly string[]): {
  findings: CoverageFinding[]
  mutations: number
} {
  const findings: CoverageFinding[] = []
  let mutations = 0
  for (const file of files) {
    for (const verb of MUTATING_VERBS) {
      const handler = findDeclaration(file, verb)
      if (!handler) continue
      mutations++
      const covered = reaches(
        handler.file,
        handler.node,
        (facts) => facts.records || facts.entersUseCase
      )
      if (covered || isExempt(handler)) continue
      const route = path.dirname(path.relative(path.join(ROOT, 'apps/sim/app'), file))
      findings.push(finding('route', `${verb} /${route}`, handler.file, handler.node))
    }
  }
  return { findings, mutations }
}

/** The string members of a top-level `const <name> = { … }`. */
export function parseConstants(source: string, name: string): Map<string, string> {
  const file = ts.createSourceFile('constants.ts', source, ts.ScriptTarget.Latest, true)
  const constants = new Map<string, string>()
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const { name: declared, initializer } of statement.declarationList.declarations) {
      const object = initializer && unwrap(initializer)
      if (declared.getText() !== name || !object || !ts.isObjectLiteralExpression(object)) continue
      for (const property of object.properties) {
        if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)) {
          constants.set(propertyName(property.name), property.initializer.text)
        }
      }
    }
  }
  return constants
}

/** Differences between a constant and its copy, one message each. */
export function constantDrift(
  expected: ReadonlyMap<string, string>,
  copy: ReadonlyMap<string, string>
): string[] {
  const messages: string[] = []
  for (const [key, value] of expected) {
    if (!copy.has(key)) messages.push(`${key} is missing: add \`${key}: '${value}'\``)
    else if (copy.get(key) !== value) messages.push(`${key} must be '${value}'`)
  }
  for (const key of copy.keys()) if (!expected.has(key)) messages.push(`${key} does not exist`)
  return messages
}

/** Assertion 3, given every action name non-test code refers to. */
export function auditActions(
  actions: Iterable<string>,
  recorded: ReadonlySet<string>,
  retired: readonly string[]
): string[] {
  const declared = new Set(actions)
  const messages: string[] = []
  for (const action of declared) {
    const isRetired = retired.includes(action)
    if (!recorded.has(action) && !isRetired) {
      messages.push(
        `AuditAction.${action} is recorded nowhere. Record it, or delete it; if stored entries carry it, add it to RETIRED_ACTIONS in scripts/check-audit-coverage.ts.`
      )
    }
    if (recorded.has(action) && isRetired) {
      messages.push(
        `AuditAction.${action} is recorded but listed as retired. Remove it from RETIRED_ACTIONS in scripts/check-audit-coverage.ts.`
      )
    }
  }
  for (const action of retired) {
    if (!declared.has(action))
      messages.push(`RETIRED_ACTIONS names ${action}, which does not exist.`)
  }
  return messages
}

/** Non-test source files under a directory. */
export function sourceFiles(directory: string, into: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (['node_modules', '.next', 'dist'].includes(entry.name)) continue
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) sourceFiles(full, into)
    else if (/(?<!\.(?:test|spec|integration|d|test-helpers))\.tsx?$/.test(entry.name)) {
      into.push(full)
    }
  }
  return into
}

function recordedActions(): Set<string> {
  const recorded = new Set<string>()
  for (const file of RECORDING_ROOTS.flatMap((root) => sourceFiles(path.join(ROOT, root)))) {
    if (file === MOCK_FILE || file.startsWith(path.join(ROOT, AUDIT_LOG_READERS))) continue
    for (const [, action] of readFileSync(file, 'utf8').matchAll(/\bAuditAction\.([A-Z0-9_]+)/g)) {
      recorded.add(action)
    }
  }
  return recorded
}

function readBaseline(current: readonly string[]): string[] {
  if (process.argv.includes('--update') && process.argv.includes('--init')) return [...current]
  if (existsSync(BASELINE)) return JSON.parse(readFileSync(BASELINE, 'utf8')) as string[]
  console.error(
    `✗ ${path.relative(ROOT, BASELINE)} is missing. Restore it from git; ` +
      'create a new one only with --update --init.'
  )
  process.exit(1)
}

function main(): void {
  const useCases = auditUseCases(
    USE_CASE_ROOTS.flatMap((root) => sourceFiles(path.join(ROOT, root))).filter((file) =>
      /UseCase\b|\bauthorize[A-Za-z]*Operation\(|\bexecute\b/.test(readFileSync(file, 'utf8'))
    )
  )
  const routes = auditRoutes(
    sourceFiles(path.join(ROOT, API_ROOT)).filter((file) => path.basename(file) === 'route.ts')
  )
  const types = readFileSync(TYPES_FILE, 'utf8')
  const mock = readFileSync(MOCK_FILE, 'utf8')
  const actions = parseConstants(types, 'AuditAction')
  if (!useCases.writes || !routes.mutations || !actions.size) {
    console.error(
      `✗ audit coverage read ${useCases.writes} write use cases, ${routes.mutations} mutating routes and ` +
        `${actions.size} actions. One of them is written in a form this script no longer parses.`
    )
    process.exit(1)
  }

  const errors = auditActions(actions.keys(), recordedActions(), RETIRED_ACTIONS)
  for (const name of ['AuditAction', 'AuditResourceType']) {
    for (const drift of constantDrift(parseConstants(types, name), parseConstants(mock, name))) {
      errors.push(`${path.relative(ROOT, MOCK_FILE)}: ${name}.${drift}, to match @sim/audit.`)
    }
  }

  const byKey = new Map(
    [...useCases.findings, ...routes.findings].map((entry) => [entry.key, entry])
  )
  const current = [...byKey.keys()].sort()
  const baseline = new Set(readBaseline(current))
  const added = [...byKey.values()].filter((entry) => !baseline.has(entry.key))
  const stale = [...baseline].filter((key) => !byKey.has(key))

  for (const kind of ['operation', 'route', 'unreadable'] as const) {
    const entries = added.filter((entry) => entry.kind === kind)
    if (entries.length === 0) continue
    for (const { key, file, line } of entries) console.error(`✗ ${key}\n    ${file}:${line}`)
    console.error(`  → ${HOW_TO_FIX[kind]}\n`)
  }
  for (const error of errors) console.error(`✗ ${error}`)
  if (added.length > 0 || errors.length > 0) process.exit(1)

  if (process.argv.includes('--update')) {
    writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`)
    console.log(`Wrote ${current.length} baseline entries to ${path.relative(ROOT, BASELINE)}`)
    return
  }
  if (stale.length > 0) {
    for (const key of stale) console.error(`  now covered or gone: ${key}`)
    console.error('\nShrink the baseline: bun run scripts/check-audit-coverage.ts --update')
    process.exit(1)
  }

  console.log(
    `✓ audit coverage: ${useCases.writes} write use cases, ${routes.mutations} mutating routes, ` +
      `${actions.size} actions (${current.length} baselined)`
  )
}

if (import.meta.main) main()
