/**
 * The Babel AST walk and error reading shared by the compiler and the code-file reader.
 */

import type { MemberExpression, Node, Statement } from '@babel/types'
import { isIndexSegment, isNameSegment, type RefSegment } from './code-files/ref-path'
import { SDK_MODULE } from './sdk'

/** The fields a thrown or recovered Babel error may carry. */
export interface BabelErrorShape {
  message?: unknown
  pos?: unknown
  loc?: { line?: unknown; column?: unknown }
}

/** A thrown value read as a Babel error; anything that is not an object reads as `{}`. */
export function babelErrorShape(error: unknown): BabelErrorShape {
  return typeof error === 'object' && error !== null ? error : {}
}

/** A Babel error's message without its trailing `(line:column)`. */
export function babelMessage(error: BabelErrorShape): string {
  const message = typeof error.message === 'string' ? error.message : 'Invalid syntax'
  return message.replace(/ \(\d+:\d+\)$/, '')
}

/** Where Babel hangs a node's comments. */
export const COMMENT_KEYS: ReadonlySet<string> = new Set([
  'leadingComments',
  'trailingComments',
  'innerComments',
])

const SKIPPED_KEYS = new Set([...COMMENT_KEYS, 'loc', 'extra'])

function isNode(value: unknown): value is Node {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  )
}

/** A child AST node with the key it sits under and a setter that puts another node there. */
interface ChildSlot {
  child: Node
  key: string
  replace: (next: Node) => void
}

/** Every child AST node of `node` with where it sits, in no particular order. */
export function childSlots(node: Node): ChildSlot[] {
  const slots: ChildSlot[] = []
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(key)) continue
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (isNode(item))
          slots.push({ child: item, key, replace: (next) => value.splice(index, 1, next) })
      })
    } else if (isNode(value)) {
      slots.push({ child: value, key, replace: (next) => Object.assign(node, { [key]: next }) })
    }
  }
  return slots
}

/** Every child AST node of `node`, in no particular order. */
export function childNodes(node: Node): Node[] {
  const children: Node[] = []
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(key)) continue
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) children.push(item)
    } else if (isNode(value)) {
      children.push(value)
    }
  }
  return children
}

/** The name a member access reads: `.name` or `['name']` (optional or not); `null` otherwise. */
export function memberName(node: Node): string | null {
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return null
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  return node.property.type === 'StringLiteral' ? node.property.value : null
}

/**
 * The reference path segment a member access writes: `.name`, `['name']` or `[0]`; `null` for any
 * other property, which no stored reference path can spell.
 */
export function memberSegment(member: MemberExpression): RefSegment | null {
  const property = member.property
  if (!member.computed) {
    return property.type === 'Identifier' && isNameSegment(property.name)
      ? { kind: 'name', name: property.name }
      : null
  }
  if (property.type === 'StringLiteral' && isNameSegment(property.value)) {
    return { kind: 'name', name: property.value }
  }
  if (property.type === 'NumericLiteral' && isIndexSegment(property.value)) {
    return { kind: 'index', index: property.value }
  }
  return null
}

/** A string literal, or a template literal with no `${}`; `null` otherwise. */
export function literalText(node: Node): string | null {
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null
  }
  return null
}

/**
 * Each named SDK export a program imports as a value, with the local name it binds
 * (`import { t as text }` gives `{ imported: 't', local: 'text' }`); type-only imports bind nothing.
 */
export function sdkImports(body: readonly Statement[]): { imported: string; local: string }[] {
  const imports: { imported: string; local: string }[] = []
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== SDK_MODULE) continue
    if (statement.importKind === 'type') continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') continue
      const { imported } = specifier
      imports.push({
        imported: imported.type === 'Identifier' ? imported.name : imported.value,
        local: specifier.local.name,
      })
    }
  }
  return imports
}

/** The names a declaration pattern binds: `a`, `{ a, b: c, ...d }`, `[a, b = 1, ...c]`. */
export function boundNames(pattern: Node | null | undefined): string[] {
  switch (pattern?.type) {
    case 'Identifier':
      return [pattern.name]
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) =>
        boundNames(property.type === 'RestElement' ? property : property.value)
      )
    case 'ArrayPattern':
      return pattern.elements.flatMap(boundNames)
    case 'AssignmentPattern':
      return boundNames(pattern.left)
    case 'RestElement':
      return boundNames(pattern.argument)
    case 'TSParameterProperty':
      return boundNames(pattern.parameter)
    default:
      return []
  }
}
