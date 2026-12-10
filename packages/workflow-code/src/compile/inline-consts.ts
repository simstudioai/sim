/**
 * Literal consts written in place of their uses before the compile reads the file.
 *
 * A workflow file holds blocks, not values, so a `const SYSTEM = 'You are…'` (at the top level or
 * in a body) has nothing to store as. When the const holds only literals and its name binds
 * nothing else in the file, each read of it compiles exactly as the literal written there would,
 * and the declaration itself is dropped: the stored workflow is the one the file means, and the
 * printed source writes the value at each use. Any other value declaration is left for the
 * compile to refuse with its usual hint.
 */

import type { Expression, File, Node, Statement } from '@babel/types'
import { boundNames, childNodes, childSlots, literalText, memberSegment } from '../babel'
import { isTemplateTag, SDK_MODULE } from '../sdk'

/**
 * The name a reference reads from, for a path a stored reference can spell (`name` or
 * `name.path[0]`); `null` for anything else.
 */
function referenceRoot(node: Node): string | null {
  if (node.type === 'Identifier') return node.name
  if (node.type !== 'MemberExpression' || memberSegment(node) === null) return null
  return referenceRoot(node.object)
}

/** What an inlinable value may hold besides literals. */
interface Allowed {
  /** The local names the file imports the SDK's template tags as (`t`, or `text` for `t as text`). */
  tags: ReadonlySet<string>
  /** Whether a template's `${}` may read outputs: only in a body, where the blocks are in scope. */
  references: boolean
  /**
   * How often each name is bound in the file. A template is copied to its reads, where its tag and
   * every name its `${}` reads resolve again, so each must be bound exactly once to mean the same
   * binding there (a loop param named `start` would otherwise turn `start.x` into `<loop.x>`).
   * Absent, binding counts are not checked.
   */
  counts?: ReadonlyMap<string, number>
}

/** Whether `name` resolves to the same binding wherever it is read. */
function bindsOnce(name: string, allowed: Allowed): boolean {
  return allowed.counts === undefined || allowed.counts.get(name) === 1
}

/**
 * Whether `node` is a value a param can hold as written: a literal, or arrays and objects of
 * them. With `references`, an SDK template (`` t`Hi ${start.name}` ``) whose `${}` only read
 * outputs counts too: written in a body, with each name it reads bound once, its references read
 * the same blocks at every use.
 */
function isInlinable(node: Node | null | undefined, allowed: Allowed): node is Expression {
  if (!node) return false
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
      return true
    case 'TemplateLiteral':
      return literalText(node) !== null
    case 'TaggedTemplateExpression':
      return (
        node.tag.type === 'Identifier' &&
        allowed.tags.has(node.tag.name) &&
        bindsOnce(node.tag.name, allowed) &&
        (node.quasi.expressions.length === 0 ||
          (allowed.references &&
            node.quasi.expressions.every((expression) => {
              const root = referenceRoot(expression)
              return root !== null && bindsOnce(root, allowed)
            })))
      )
    case 'UnaryExpression':
      return node.operator === '-' && node.argument.type === 'NumericLiteral'
    case 'ArrayExpression':
      return node.elements.every((element) => element !== null && isInlinable(element, allowed))
    case 'ObjectExpression':
      return node.properties.every(
        (property) =>
          property.type === 'ObjectProperty' &&
          !property.computed &&
          !property.shorthand &&
          (property.key.type === 'Identifier' ||
            property.key.type === 'StringLiteral' ||
            property.key.type === 'NumericLiteral') &&
          isInlinable(property.value, allowed)
      )
    default:
      return false
  }
}

/** A declarator's value without `as const` or `satisfies T`, which change only its type. */
function unwrapType(node: Node | null | undefined): Node | null | undefined {
  return node?.type === 'TSAsExpression' || node?.type === 'TSSatisfiesExpression'
    ? unwrapType(node.expression)
    : node
}

/** Whether the identifier at `parent[key]` reads a binding rather than naming a property or one. */
function isRead(parent: Node, key: string): boolean {
  switch (parent.type) {
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return key !== 'property' || parent.computed
    case 'ObjectProperty':
    case 'ObjectMethod':
      return key !== 'key' || parent.computed
    case 'VariableDeclarator':
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'TSTypeReference':
      return false
    default:
      return true
  }
}

/** Whether `node` holds an identifier, so a copy of it may read another inlined const. */
function holdsIdentifier(node: Node): boolean {
  return node.type === 'Identifier' || childNodes(node).some(holdsIdentifier)
}

/** A deep copy of a parsed node: plain objects, arrays and primitives only. */
function copyOf<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copyOf) as T
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyOf(item)])) as T
}

/** A copy of `value` for one use: inside a template's `${}`, a backtick string becomes a string. */
function useOf(value: Expression, inTemplate: boolean): Expression {
  const copy = copyOf(value)
  if (!inTemplate || copy.type !== 'TemplateLiteral') return copy
  return {
    type: 'StringLiteral',
    value: literalText(copy) ?? '',
    start: copy.start,
    end: copy.end,
    loc: copy.loc,
  }
}

/**
 * One walk: how often each name is bound, which names the SDK's template tags are imported as,
 * and whether any const could be inlined at all.
 */
function scan(ast: File): { counts: Map<string, number>; tags: Set<string>; candidates: boolean } {
  const counts = new Map<string, number>()
  const tags = new Set<string>()
  for (const statement of ast.program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== SDK_MODULE) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier') continue
      const imported =
        specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : specifier.imported.value
      if (isTemplateTag(imported)) tags.add(specifier.local.name)
    }
  }
  let candidates = false
  const add = (pattern: Node | null | undefined) => {
    for (const name of boundNames(pattern)) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const visit = (node: Node) => {
    switch (node.type) {
      case 'VariableDeclarator':
        add(node.id)
        candidates ||= isInlinable(unwrapType(node.init), { tags, references: true })
        break
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
      case 'FunctionDeclaration':
      case 'ObjectMethod':
        for (const param of node.params) add(param)
        break
      case 'ImportSpecifier':
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
        add(node.local)
        break
    }
    for (const child of childNodes(node)) visit(child)
  }
  visit(ast.program)
  return { counts, tags, candidates }
}

/**
 * Replaces every read of an inlinable literal const with its value and removes the declaration,
 * in place. A const is inlinable when every declarator of its `const` statement binds one name to
 * an inlinable value, that name is bound nowhere else in the file, and the statement sits directly
 * in the program or a block body; its reads are replaced only within that scope.
 *
 * The values written in place, counted by their source length, may total at most `maxBytes`: a
 * const read many times, or one that reads another, cannot turn a small file into an unbounded
 * one. Returns the read past that budget (the walk stops there), else `null`.
 */
export function inlineLiteralConsts(ast: File, maxBytes: number): Node | null {
  const { counts, tags, candidates } = scan(ast)
  if (!candidates) return null
  let budget = maxBytes
  let over: Node | null = null
  const inlinable = (statement: Statement, references: boolean) => {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') return null
    const values = new Map<string, Expression>()
    for (const declarator of statement.declarations) {
      const init = unwrapType(declarator.init)
      if (declarator.id.type !== 'Identifier' || declarator.id.typeAnnotation) return null
      if (counts.get(declarator.id.name) !== 1 || !isInlinable(init, { tags, references, counts }))
        return null
      values.set(declarator.id.name, init)
    }
    return values
  }

  const visit = (node: Node, scope: ReadonlyMap<string, Expression>) => {
    if (over) return
    let inner = scope
    if (node.type === 'Program' || node.type === 'BlockStatement') {
      const own = new Map<string, Expression>()
      const kept = node.body.filter((statement) => {
        const values = inlinable(statement, node.type === 'BlockStatement')
        for (const [name, value] of values ?? []) own.set(name, value)
        return values === null
      })
      if (own.size > 0) {
        node.body = kept
        inner = new Map([...scope, ...own])
      }
    }
    if (inner.size === 0) {
      for (const child of childNodes(node)) visit(child, inner)
      return
    }
    for (const { child, key, replace } of childSlots(node)) {
      const value =
        child.type === 'Identifier' && isRead(node, key) ? inner.get(child.name) : undefined
      if (child.type !== 'Identifier' || !value) {
        visit(child, inner)
        continue
      }
      budget -= Math.max(1, (value.end ?? 0) - (value.start ?? 0))
      if (budget < 0) {
        over = child
        return
      }
      if (node.type === 'ObjectProperty') node.shorthand = false
      const use = useOf(value, node.type === 'TemplateLiteral' && key === 'expressions')
      replace(use)
      if (!holdsIdentifier(use)) continue
      // A value may read another inlined const; never its own name, which would not end.
      const rest = new Map(inner)
      rest.delete(child.name)
      visit(use, rest)
    }
  }
  visit(ast.program, new Map())
  return over
}
