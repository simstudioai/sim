#!/usr/bin/env bun
/**
 * Keeps personal API keys and OAuth access tokens admitted together in semantic
 * operation policies. Resolves spreads, conditionals (each branch is checked as
 * its own policy), and names bound exactly once in the file, by a `const`; an
 * unreadable value policy fails the audit instead of disappearing from its coverage.
 * Principal branching and declarations outside application/operations.ts still
 * require application authorization tests.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from '@typescript/typescript6'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_ROOTS = ['apps/sim/lib', 'apps/sim/ee']
const OPERATIONS_FILE = 'operations.ts'
/** Bounds the policies one declaration's conditionals can expand into. */
const MAX_ALTERNATIVES = 64

/** The pair that must travel together. */
export const USER_CREDENTIAL_PRINCIPAL_KINDS = ['personal_api_key', 'oauth_access_token'] as const

interface Finding {
  file: string
  line: number
  message: string
}

function walk(directory: string, into: string[]): string[] {
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === '.next') continue
    const full = join(directory, entry)
    if (statSync(full).isDirectory()) walk(full, into)
    else if (entry === OPERATIONS_FILE) into.push(full)
  }
  return into
}

interface PrincipalKindDeclaration {
  line: number
  /** Every kind list the policy can produce: one per combination of conditional branches. */
  alternatives: string[][]
  unresolved?: 'unreadable' | 'too-many-branches'
}

/** Raised when a policy's conditionals expand past {@link MAX_ALTERNATIVES}. */
class TooManyBranches extends Error {}

/** Names a binding can be declared under, so a constant is trusted only when nothing shadows it. */
function bindingName(node: ts.Node): string | undefined {
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isImportClause(node) ||
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportEqualsDeclaration(node)) &&
    node.name &&
    ts.isIdentifier(node.name)
  ) {
    return node.name.text
  }
  return undefined
}

/** Reads value policies and literal tuple declarations, without matching comments or strings. */
export function parsePrincipalKindLiterals(source: string): PrincipalKindDeclaration[] {
  const file = ts.createSourceFile(OPERATIONS_FILE, source, ts.ScriptTarget.Latest, true)
  const bindingCounts = new Map<string, number>()
  const constInitializers = new Map<string, ts.Expression>()
  const declarations: PrincipalKindDeclaration[] = []

  function collect(node: ts.Node): void {
    const name = bindingName(node)
    if (name) bindingCounts.set(name, (bindingCounts.get(name) ?? 0) + 1)
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      node.parent.flags & ts.NodeFlags.Const
    ) {
      constInitializers.set(node.name.text, node.initializer)
    }
    ts.forEachChild(node, collect)
  }
  collect(file)

  /** A name resolves only when it is bound once in the file, by a `const`, so scope cannot matter. */
  function constantValue(name: string): ts.Expression | undefined {
    return bindingCounts.get(name) === 1 ? constInitializers.get(name) : undefined
  }

  function readKinds(node: ts.Node, seen = new Set<string>()): string[][] | undefined {
    if (ts.isStringLiteral(node)) return [[node.text]]
    if (ts.isLiteralTypeNode(node)) return readKinds(node.literal, seen)
    if (ts.isTypeOperatorNode(node)) return readKinds(node.type, seen)
    if (
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isParenthesizedExpression(node)
    ) {
      return readKinds(node.expression, seen)
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'Object' &&
      node.expression.name.text === 'freeze' &&
      node.arguments.length === 1
    ) {
      return readKinds(node.arguments[0], seen)
    }
    if (ts.isIdentifier(node)) {
      const initializer = constantValue(node.text)
      if (!initializer || seen.has(node.text)) return undefined
      return readKinds(initializer, new Set([...seen, node.text]))
    }
    if (ts.isSpreadElement(node)) return readKinds(node.expression, seen)
    if (ts.isConditionalExpression(node)) {
      const whenTrue = readKinds(node.whenTrue, seen)
      const whenFalse = readKinds(node.whenFalse, seen)
      if (!whenTrue || !whenFalse) return undefined
      const alternatives = [...whenTrue, ...whenFalse]
      if (alternatives.length > MAX_ALTERNATIVES) throw new TooManyBranches()
      return alternatives
    }
    if (ts.isArrayLiteralExpression(node) || ts.isTupleTypeNode(node)) {
      let alternatives: string[][] = [[]]
      for (const element of node.elements) {
        const resolved = readKinds(element, seen)
        if (!resolved) return undefined
        alternatives = alternatives.flatMap((prefix) =>
          resolved.map((kinds) => [...prefix, ...kinds])
        )
        if (alternatives.length > MAX_ALTERNATIVES) throw new TooManyBranches()
      }
      return alternatives
    }
    return undefined
  }

  /**
   * The expression a `principalKinds` member declares, `undefined` when it declares none, or
   * `null` for any other node.
   */
  function policyValue(node: ts.Node): ts.Node | undefined | null {
    if (
      !(
        ts.isPropertyAssignment(node) ||
        ts.isPropertySignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isShorthandPropertyAssignment(node)
      ) ||
      node.name.getText(file).replace(/['"]/g, '') !== 'principalKinds'
    ) {
      return null
    }
    if (ts.isPropertyAssignment(node)) return node.initializer
    if (ts.isShorthandPropertyAssignment(node)) return node.name
    if (ts.isPropertyDeclaration(node)) return node.initializer ?? node.type
    return node.type
  }

  /** A type-only member is checked at its concrete value definitions, so it may stay unread. */
  function isTypeOnly(node: ts.Node): boolean {
    return ts.isPropertySignature(node) || (ts.isPropertyDeclaration(node) && !node.initializer)
  }

  function visit(node: ts.Node): void {
    const value = policyValue(node)
    if (value !== null) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
      let alternatives: string[][] | undefined
      let unresolved: PrincipalKindDeclaration['unresolved'] = 'unreadable'
      try {
        alternatives = value && readKinds(value)
      } catch (error) {
        if (!(error instanceof TooManyBranches)) throw error
        unresolved = 'too-many-branches'
      }
      if (alternatives) declarations.push({ line, alternatives })
      else if (!isTypeOnly(node)) declarations.push({ line, alternatives: [], unresolved })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return declarations
}

/** One operations file's findings, so the assertion is testable without a tree on disk. */
export function auditSource(file: string, source: string): { findings: Finding[]; pairs: number } {
  const findings = new Map<string, Finding>()
  let pairs = 0
  const [personal, oauth] = USER_CREDENTIAL_PRINCIPAL_KINDS
  const report = (line: number, message: string) =>
    findings.set(`${line}:${message}`, { file, line, message })

  for (const declaration of parsePrincipalKindLiterals(source)) {
    if (declaration.unresolved === 'too-many-branches') {
      report(
        declaration.line,
        `principalKinds has more than ${MAX_ALTERNATIVES} branch combinations; split the policy so credential parity is audited.`
      )
      continue
    }
    if (declaration.unresolved) {
      report(
        declaration.line,
        'Cannot resolve principalKinds; use a literal or a local constant so credential parity is audited.'
      )
      continue
    }
    let admitsPair = false
    for (const kinds of declaration.alternatives) {
      const hasPersonal = kinds.includes(personal)
      const hasOauth = kinds.includes(oauth)
      if (hasPersonal && hasOauth) {
        admitsPair = true
        continue
      }
      if (!hasPersonal && !hasOauth) continue
      const named = hasPersonal ? personal : oauth
      const missing = hasPersonal ? oauth : personal
      report(
        declaration.line,
        `principalKinds names '${named}' without '${missing}'. A personal API key and an OAuth ` +
          'access token are the same authorization class — a person acting through their own ' +
          'bearer credential — so an operation admits both or neither. Add the missing kind.'
      )
    }
    if (admitsPair) pairs++
  }

  return { findings: [...findings.values()], pairs }
}

function main(): void {
  const files = SCAN_ROOTS.flatMap((root) => walk(join(ROOT, root), []))
    .map((file) => relative(ROOT, file))
    .sort()

  const findings: Finding[] = []
  let pairs = 0
  for (const file of files) {
    const result = auditSource(file, readFileSync(join(ROOT, file), 'utf8'))
    findings.push(...result.findings)
    pairs += result.pairs
  }

  if (pairs === 0 && findings.length === 0) {
    findings.push({
      file: SCAN_ROOTS.join(', '),
      line: 1,
      message:
        `no principalKinds literal naming both ${USER_CREDENTIAL_PRINCIPAL_KINDS.join(' and ')} ` +
        `was found under ${SCAN_ROOTS.join(' or ')}. Either no operation admits user credentials any more, or ` +
        'policies are now written in a form this audit cannot read — both mean it is passing ' +
        'without checking anything.',
    })
  }

  if (findings.length > 0) {
    console.error(
      `check:principal-kind-parity — ${findings.length} finding${findings.length === 1 ? '' : 's'}:\n`
    )
    for (const finding of findings) {
      console.error(`  ${finding.file}:${finding.line}\n    ${finding.message}\n`)
    }
    process.exit(1)
  }

  console.log(
    `check:principal-kind-parity — ${files.length} operations files, ${pairs} policies admit both user-credential kinds.`
  )
}

if (import.meta.main) main()
