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

import type { Comment, Expression, File, Node, Statement } from '@babel/types'
import { utf8ByteLengthRange } from '@sim/utils/paste'
import {
  boundNames,
  childNodes,
  childSlots,
  literalText,
  memberSegment,
  sdkImports,
} from '../babel'
import { isTemplateTag } from '../sdk'
import type { Reporter } from './report'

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
          (property.key.type === 'Identifier' ||
            property.key.type === 'StringLiteral' ||
            property.key.type === 'NumericLiteral') &&
          isInlinable(property.value, allowed)
      )
    default:
      return false
  }
}

/** A declarator's value without `as const` or `satisfies T`, which change only its type, as a `: T` annotation does. */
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
  const tags = new Set(
    sdkImports(ast.program.body)
      .filter(({ imported }) => isTemplateTag(imported))
      .map(({ local }) => local)
  )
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
 * With its values written in place, `text` (what `ast` was parsed from) may be at most `maxBytes`
 * of UTF-8: a const read many times, or one that reads another, cannot turn a small file into an
 * unbounded one. Returns the read past that limit (`over`; the walk stops there) and the
 * declarations removed, whose comments lose their place.
 */
export function inlineLiteralConsts(
  ast: File,
  text: string,
  maxBytes: number
): { over: Node | null; removed: Statement[] } {
  const removed: Statement[] = []
  const { counts, tags, candidates } = scan(ast)
  if (!candidates) return { over: null, removed }
  const bytesOf = (node: Node) => utf8ByteLengthRange(text, node.start ?? 0, node.end ?? 0)
  let room = maxBytes - utf8ByteLengthRange(text)
  // The values written at least once: the first copy takes the declaration's place in the size.
  const placed = new Set<Expression>()
  let over: Node | null = null
  const expanding = new Set<string>()
  const inlinable = (statement: Statement, references: boolean) => {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') return null
    const values = new Map<string, Expression>()
    for (const declarator of statement.declarations) {
      const init = unwrapType(declarator.init)
      if (declarator.id.type !== 'Identifier') return null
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
        if (values === null) return true
        for (const [name, value] of values) own.set(name, value)
        removed.push(statement)
        return false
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
        child.type === 'Identifier' && isRead(node, key) && !expanding.has(child.name)
          ? inner.get(child.name)
          : undefined
      if (child.type !== 'Identifier' || !value) {
        visit(child, inner)
        continue
      }
      // A shorthand property's name stays, as its key.
      if (node.type !== 'ObjectProperty' || !node.shorthand) room += bytesOf(child)
      if (placed.has(value)) room -= bytesOf(value)
      placed.add(value)
      if (room < 0) {
        over = child
        return
      }
      if (node.type === 'ObjectProperty') node.shorthand = false
      const use = useOf(value, node.type === 'TemplateLiteral' && key === 'expressions')
      replace(use)
      // A value may read another inlined const; never its own name, which would not end.
      expanding.add(child.name)
      visit(use, inner)
      expanding.delete(child.name)
    }
  }
  visit(ast.program, new Map())
  return { over, removed }
}

/**
 * Warns on each comment a removed declaration carried, above it, on its line or inside its value:
 * with the declaration gone, the comment moves to the nearest anchor on the next print.
 */
export function reportRemovedComments(
  file: string,
  reporter: Reporter,
  comments: readonly Comment[],
  removed: readonly Statement[]
): void {
  if (removed.length === 0) return
  const attached = new Set(
    removed.flatMap((statement) =>
      [...(statement.leadingComments ?? []), ...(statement.trailingComments ?? [])].map(
        (comment) => comment.start
      )
    )
  )
  // Removed declarations never overlap and comments come in source order, so one forward pass
  // over both finds the declaration around each comment.
  const ranges = removed
    .map((statement) => ({ start: statement.start ?? 0, end: statement.end ?? 0 }))
    .sort((a, b) => a.start - b.start)
  let next = 0
  for (const comment of comments) {
    const start = comment.start ?? 0
    const end = comment.end ?? start
    while (next < ranges.length && ranges[next].end < end) next++
    const inside = next < ranges.length && ranges[next].start <= start
    if (!inside && !attached.has(comment.start)) continue
    reporter.report(
      'W_COMMENT_MOVED',
      'This comment was on a const written where it is read; it moves to the nearest anchor on the next print.',
      { file, start, end },
      { hint: 'Put comments above a block, a param, or a wiring statement.' }
    )
  }
}
