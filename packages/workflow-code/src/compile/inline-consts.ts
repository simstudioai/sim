/**
 * Literal consts written in place of their uses before the compile reads the file.
 *
 * A workflow file holds blocks, not values, so a `const SYSTEM = 'You are…'` (at the top level or
 * in a body) has nothing to store as. When the const holds only literals and its name binds
 * nothing else in the file, each read of it compiles exactly as the literal written there would,
 * and the declaration itself is dropped: the stored workflow is the one the file means, and the
 * printed source writes the value at each use. A static member read of one (`H.url`, `L[0]`)
 * compiles as the field written there. A read inside a template's `${}` is written there only when
 * the template can splice the value as text, and refused otherwise. Any other value declaration is
 * left for the compile to refuse, with why a const of literals was not written in place.
 */

import type {
  Comment,
  Expression,
  File,
  Identifier,
  Node,
  ObjectExpression,
  Statement,
  StringLiteral,
} from '@babel/types'
import {
  boundNames,
  childNodes,
  childSlots,
  COMMENT_KEYS,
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
   * The lines each name is bound at in the file. A template is copied to its reads, where its tag
   * and every name its `${}` reads resolve again, so each must be bound exactly once to mean the
   * same binding there (a loop param named `start` would otherwise turn `start.x` into
   * `<loop.x>`). Absent, binding counts are not checked.
   */
  bound?: ReadonlyMap<string, readonly number[]>
  /** The literal consts in scope: a template's `${}` may read one, or a field of one. */
  consts?: ReadonlyMap<string, Expression>
}

/** Whether `name` resolves to the same binding wherever it is read. */
function bindsOnce(name: string, allowed: Allowed): boolean {
  return allowed.bound === undefined || allowed.bound.get(name)?.length === 1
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
        node.quasi.expressions.every((expression) => {
          const read = chainRoot(expression)
          if (read.type === 'Identifier' && allowed.consts?.has(read.name)) return true
          const root = allowed.references ? referenceRoot(expression) : null
          return root !== null && bindsOnce(root, allowed)
        })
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

/** The names an inlinable value's templates resolve where it is written: each tag and `${}` root. */
function templateNames(node: Node): string[] {
  switch (node.type) {
    case 'TaggedTemplateExpression':
      return [
        ...(node.tag.type === 'Identifier' ? [node.tag.name] : []),
        ...node.quasi.expressions.flatMap((expression) => referenceRoot(expression) ?? []),
      ]
    case 'ArrayExpression':
      return node.elements.flatMap((element) => (element ? templateNames(element) : []))
    case 'ObjectExpression':
      return node.properties.flatMap((property) =>
        property.type === 'ObjectProperty' ? templateNames(property.value) : []
      )
    default:
      return []
  }
}

/** How often and where a name is bound, its first few lines: `2 times (lines 3, 8)`. */
function boundAt(lines: readonly number[]): string {
  const shown = [...new Set(lines.slice(0, 10))].sort((a, b) => a - b)
  const more = (lines.at(-1) ?? 0) > (shown.at(-1) ?? 0)
  return `${lines.length} times (line${shown.length === 1 && !more ? '' : 's'} ${shown.join(', ')}${more ? ', …' : ''})`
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
    case 'UpdateExpression':
      return false
    case 'AssignmentExpression':
    case 'ForInStatement':
    case 'ForOfStatement':
      return key !== 'left'
    default:
      return true
  }
}

/** The node a member chain or call on one (`H.a`, `L[0].b`, `H.f()`) starts from; `node` for any other. */
function chainRoot(node: Node): Node {
  switch (node.type) {
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return chainRoot(node.object)
    case 'CallExpression':
    case 'OptionalCallExpression':
      return chainRoot(node.callee)
    default:
      return node
  }
}

/**
 * The identifier a read at `parent[key]` starts from: `child` itself when it reads a binding, or
 * the name a member chain or call on one starts from; `null` for anything else.
 */
function readRoot(parent: Node, key: string, child: Node): Identifier | null {
  if (child.type === 'Identifier') return isRead(parent, key) ? child : null
  const root = chainRoot(child)
  return root !== child && root.type === 'Identifier' && isRead(parent, key) ? root : null
}

/** Why a read of a const is refused, and the fix. */
interface Refusal {
  message: string
  hint: string
}

/** A read {@link inlineLiteralConsts} refused, where it is written. */
interface RefusedRead extends Refusal {
  start: number
  end: number
}

/** The text an object property's key names: `a`, `'a'` and `1` name `a`, `a` and `1`. */
function keyText(property: ObjectExpression['properties'][number]): string | null {
  if (property.type !== 'ObjectProperty') return null
  const { key } = property
  if (key.type === 'Identifier') return key.name
  if (key.type === 'StringLiteral') return key.value
  return key.type === 'NumericLiteral' ? String(key.value) : null
}

/** An object literal's fields by key (like JS, the last one written), and the hint for a key it lacks. */
interface Fields {
  byKey: ReadonlyMap<string, Node>
  hint: string
}

/** Each object's {@link Fields}, built at its first read, so many reads of a large one stay linear. */
const fieldsCache = new WeakMap<ObjectExpression, Fields>()

function fieldsOf(object: ObjectExpression): Fields {
  const cached = fieldsCache.get(object)
  if (cached) return cached
  const byKey = new Map<string, Node>()
  const keys: string[] = []
  for (const entry of object.properties) {
    const key = keyText(entry)
    if (entry.type !== 'ObjectProperty' || key === null) continue
    keys.push(key)
    // An object literal's `__proto__` sets its prototype (or nothing); it is never a field.
    if (key !== '__proto__') byKey.set(key, entry.value)
  }
  const hint =
    keys.length === 0
      ? 'Write the value here.'
      : `Read one of its fields (${keys.slice(0, 5).join(', ')}${keys.length > 5 ? ', …' : ''}), or write the value here.`
  const fields = { byKey, hint }
  fieldsCache.set(object, fields)
  return fields
}

/**
 * What a read of a const holding `value` reads: the value itself for its name, the field written
 * there for a member chain with literal keys (`H.url`, `H['a'].b`, `L[0]`), or why the read is
 * refused: a call, an optional chain, a key that is not a literal, or a field `value` does not
 * hold. Messages quote the read through `textOf`.
 */
function fieldOf(
  read: Node,
  value: Expression,
  textOf: (node: Node) => string
): { node: Node } | Refusal {
  if (read.type === 'CallExpression' || read.type === 'OptionalCallExpression') {
    return {
      message: `${textOf(read)} is a call, and nothing in a workflow file runs.`,
      hint:
        value.type === 'ObjectExpression' || value.type === 'ArrayExpression'
          ? `Read a field of ${textOf(chainRoot(read))}, or write the value here.`
          : 'Write the value here.',
    }
  }
  if (read.type !== 'MemberExpression' && read.type !== 'OptionalMemberExpression') {
    return { node: value }
  }
  const object = fieldOf(read.object, value, textOf)
  if (!('node' in object)) return object
  const name = textOf(read.object)
  if (read.optional) {
    return {
      message: 'An optional chain is not supported.',
      hint: "Use . or [] in place of ?.: a const's fields are known.",
    }
  }
  const { property } = read
  const key = !read.computed
    ? property.type === 'Identifier'
      ? property.name
      : null
    : property.type === 'StringLiteral' || property.type === 'NumericLiteral'
      ? property.value
      : property.type === 'UnaryExpression' &&
          property.operator === '-' &&
          property.argument.type === 'NumericLiteral'
        ? -property.argument.value
        : null
  if (key === null) {
    return {
      message: `${textOf(read)} reads a key that is not a literal.`,
      hint: `Use a literal key: ${name}.key, ${name}['key'] or ${name}[0].`,
    }
  }
  const written = textOf(property)
  const holder = object.node
  if (holder.type === 'ArrayExpression') {
    const { elements } = holder
    // Like JS, `L['0']` reads the element `L[0]` does.
    const index = Number(key)
    const element =
      Number.isInteger(index) &&
      String(index) === String(key) &&
      index >= 0 &&
      index < elements.length
        ? elements[index]
        : null
    if (element) return { node: element }
    return {
      message: `${name} has no element ${written}.`,
      hint:
        elements.length === 0
          ? 'Write the value here.'
          : `Read an element by its index, ${name}[0] to ${name}[${elements.length - 1}].`,
    }
  }
  if (holder.type === 'ObjectExpression') {
    const fields = fieldsOf(holder)
    const found = fields.byKey.get(String(key))
    return found
      ? { node: found }
      : { message: `${name} has no field ${written}.`, hint: fields.hint }
  }
  return {
    message: `${name} holds a single value, which has no fields.`,
    hint: `Read ${name} itself.`,
  }
}

/**
 * A deep copy of a parsed node: plain objects, arrays and primitives only. Comments stay behind:
 * the size limit counts a value without those around it, so copies of them would be unbounded.
 */
function copyOf<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copyOf) as T
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !COMMENT_KEYS.has(key))
      .map(([key, item]) => [key, copyOf(item)])
  ) as T
}

/**
 * The UTF-8 bytes of `text` before each index, so measuring a range costs the same at any length.
 * A surrogate pair's four bytes count at its first half; a lone half takes three, as encoded.
 */
function utf8Offsets(text: string): Uint32Array {
  const offsets = new Uint32Array(text.length + 1)
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    const pairStart = isPair(unit, text.charCodeAt(i + 1))
    const pairEnd = i > 0 && isPair(text.charCodeAt(i - 1), unit)
    const bytes = unit < 0x80 ? 1 : unit < 0x800 ? 2 : pairStart ? 4 : pairEnd ? 0 : 3
    offsets[i + 1] = offsets[i] + bytes
  }
  return offsets
}

/** Whether two code units are the halves of one surrogate pair. */
function isPair(high: number, low: number): boolean {
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff
}

/** A string literal holding `value`, spanning `at`. */
function stringAt(value: string, at: Node): StringLiteral {
  return { type: 'StringLiteral', value, start: at.start, end: at.end, loc: at.loc }
}

/**
 * Whether a template's `${}` takes `value` as text, as the template compile does: a string, a
 * backtick string, or a number written without a sign.
 */
function isSpliceable(value: Node): boolean {
  return (
    value.type === 'StringLiteral' ||
    value.type === 'TemplateLiteral' ||
    value.type === 'NumericLiteral'
  )
}

/** A copy of `value` for one use: inside a template's `${}`, a backtick string becomes a string. */
function expressionFor(value: Node, inTemplate: boolean): Node {
  const copy = copyOf(value)
  if (!inTemplate || copy.type !== 'TemplateLiteral') return copy
  return stringAt(literalText(copy) ?? '', copy)
}

/**
 * One walk: the lines each name is bound at, which names the SDK's template tags are imported
 * as, and whether any const could be inlined at all.
 */
function scan(ast: File): {
  bound: Map<string, number[]>
  tags: Set<string>
  candidates: boolean
} {
  const bound = new Map<string, number[]>()
  const tags = new Set(
    sdkImports(ast.program.body)
      .filter(({ imported }) => isTemplateTag(imported))
      .map(({ local }) => local)
  )
  let candidates = false
  const add = (pattern: Node | null | undefined) => {
    const line = pattern?.loc?.start.line ?? 0
    for (const name of boundNames(pattern)) {
      const lines = bound.get(name)
      if (lines) lines.push(line)
      else bound.set(name, [line])
    }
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
  return { bound, tags, candidates }
}

/** A declaration {@link inlineLiteralConsts} removed, with the statement before it in its body. */
interface RemovedConst {
  statement: Statement
  previous: Statement | null
}

/**
 * Replaces every read of an inlinable literal const with its value and removes the declaration,
 * in place. A const is inlinable when every declarator of its `const` statement binds one name to
 * an inlinable value, that name is bound nowhere else in the file, and the statement sits directly
 * in the program or a block body; its reads are replaced only within that scope. A static member
 * read of one (`H.url`, `H['a'].b`, `L[0]`) is replaced by the field written there.
 *
 * With its values written in place, `text` (what `ast` was parsed from) may be at most `maxBytes`
 * of UTF-8: a const read many times, or one that reads another, cannot turn a small file into an
 * unbounded one. Returns the read past that limit (`over`; the walk stops there), the
 * declarations removed, whose comments may lose their place, the reads refused (`refused`: a
 * member read of a field the value does not hold, a call on a const, or a read inside a template's
 * `${}` of a value it cannot splice), which stop the compile once reported, and why each const
 * statement of literals the compile will refuse was not inlined (`declined`: a name bound more
 * than once, a name its template reads bound more than once or nowhere, or a top-level template
 * reading outputs).
 */
export function inlineLiteralConsts(
  ast: File,
  text: string,
  maxBytes: number
): {
  over: Node | null
  removed: RemovedConst[]
  refused: RefusedRead[]
  declined: Map<Statement, string>
} {
  const removed: RemovedConst[] = []
  const refused: RefusedRead[] = []
  const declined = new Map<Statement, string>()
  const { bound, tags, candidates } = scan(ast)
  if (!candidates) return { over: null, removed, refused, declined }
  const offsets = utf8Offsets(text)
  const bytesOf = (node: Node) => offsets[node.end ?? 0] - offsets[node.start ?? 0]
  const textOf = (node: Node) => text.slice(node.start ?? 0, node.end ?? 0)
  let room = maxBytes - offsets[text.length]
  // The consts read at least once: the first read of each takes its declaration's place in the size.
  const placed = new Set<Expression>()
  let over: Node | null = null
  const expanding = new Set<string>()
  // The consts in scope at the walk's position. One map serves every block: an inlinable name is
  // bound once in the file, so no block's const shadows another's.
  const scope = new Map<string, Expression>()
  const whyDeclined = (values: ReadonlyMap<string, Expression>, inBody: boolean) => {
    for (const [name, value] of values) {
      const lines = bound.get(name) ?? []
      if (lines.length !== 1) {
        return `${name} is bound ${boundAt(lines)}; rename one so its value is written at each read.`
      }
      for (const read of templateNames(value)) {
        const readLines = bound.get(read) ?? []
        if (readLines.length === 0) {
          return `${read}, which ${name}'s template reads, is bound nowhere in the file; read a block or variable that exists.`
        }
        if (readLines.length > 1) {
          return `${read}, which ${name}'s template reads, is bound ${boundAt(readLines)}; rename one so ${name} is written at each read.`
        }
      }
      if (!inBody && !isInlinable(value, { tags, references: false, consts: scope })) {
        return `${name}'s template reads names in its \${}, which only a const in the workflow body may; declare ${name} inside the body.`
      }
    }
    return null
  }
  const inlinable = (statement: Statement, inBody: boolean) => {
    if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') return null
    const values = new Map<string, Expression>()
    for (const declarator of statement.declarations) {
      const init = unwrapType(declarator.init)
      if (
        declarator.id.type !== 'Identifier' ||
        !isInlinable(init, { tags, references: true, consts: scope })
      )
        return null
      values.set(declarator.id.name, init)
    }
    for (const [name, value] of values) {
      if (
        bound.get(name)?.length !== 1 ||
        !isInlinable(value, { tags, references: inBody, bound, consts: scope })
      ) {
        const why = whyDeclined(values, inBody)
        if (why) declined.set(statement, why)
        return null
      }
    }
    return values
  }

  // `quasi`: whether `node` is a tagged template's text, whose `${}` the template compile reads.
  const visit = (node: Node, quasi = false) => {
    if (over) return
    const own: string[] = []
    if (node.type === 'Program' || node.type === 'BlockStatement') {
      const kept = node.body.filter((statement, index, body) => {
        const values = inlinable(statement, node.type === 'BlockStatement')
        if (values === null) return true
        for (const [name, value] of values) {
          own.push(name)
          scope.set(name, value)
        }
        removed.push({ statement, previous: body[index - 1] ?? null })
        return false
      })
      if (own.length > 0) node.body = kept
    }
    if (scope.size === 0) {
      for (const child of childNodes(node)) visit(child)
      return
    }
    for (const { child, key, replace } of childSlots(node)) {
      const root = readRoot(node, key, child)
      const value = root && !expanding.has(root.name) ? scope.get(root.name) : undefined
      if (!root || !value) {
        visit(child, node.type === 'TaggedTemplateExpression' && key === 'quasi')
        continue
      }
      const read = textOf(child)
      const refuse = (refusal: Refusal) => {
        refused.push({ ...refusal, start: child.start ?? 0, end: child.end ?? 0 })
      }
      const field = fieldOf(child, value, textOf)
      if (!('node' in field)) {
        refuse(field)
        continue
      }
      const inTemplate = quasi && key === 'expressions'
      if (inTemplate && !isSpliceable(field.node)) {
        refuse({
          message: `${read} holds a value a template's \${} cannot take: only a string or an unsigned number is spliced as text.`,
          hint: "Write the value into the template's text.",
        })
        continue
      }
      // A shorthand property's name stays, as its key.
      if (node.type !== 'ObjectProperty' || !node.shorthand) room += bytesOf(child)
      if (placed.has(value)) room -= bytesOf(field.node)
      placed.add(value)
      if (room < 0) {
        over = child
        return
      }
      if (node.type === 'ObjectProperty') node.shorthand = false
      const use = expressionFor(field.node, inTemplate)
      replace(use)
      // A value may read another inlined const; never its own name, which would not end.
      expanding.add(root.name)
      visit(use)
      expanding.delete(root.name)
    }
    for (const name of own) scope.delete(name)
  }
  visit(ast.program)
  return { over, removed, refused, declined }
}

/**
 * Refuses each read {@link inlineLiteralConsts} could not write in place. A read copied with the
 * const that holds it is reported once, where it is written.
 */
export function reportRefusedReads(
  file: string,
  reporter: Reporter,
  reads: readonly RefusedRead[]
): void {
  const reported = new Set<number>()
  for (const { message, hint, start, end } of reads) {
    if (reported.has(start)) continue
    reported.add(start)
    reporter.report('E_UNSUPPORTED_SYNTAX', message, { file, start, end }, { hint })
  }
}

/**
 * Warns on each comment that was on a removed declaration as the comment collector places one:
 * inside its value, after it on its last line, or above it with no statement ending on the
 * comment's line. With the declaration gone, such a comment moves to the nearest anchor on the next
 * print. Babel also attaches the comments around a declaration that sit on its neighbours (one
 * after the statement above, on its line; one on its own line below): those stay put.
 */
export function reportRemovedComments(
  file: string,
  reporter: Reporter,
  comments: readonly Comment[],
  removed: readonly RemovedConst[]
): void {
  if (removed.length === 0) return
  const lineOf = (offset: number | null | undefined) =>
    reporter.span({ file, start: offset ?? 0, end: offset ?? 0 }).line
  const carried = new Set<number | null | undefined>()
  for (const { statement, previous } of removed) {
    const previousEnd = previous === null ? null : lineOf(previous.end)
    for (const comment of statement.leadingComments ?? []) {
      if (lineOf(comment.start) !== previousEnd) carried.add(comment.start)
    }
    const end = lineOf(statement.end)
    for (const comment of statement.trailingComments ?? []) {
      if (lineOf(comment.start) === end) carried.add(comment.start)
    }
  }
  // Removed declarations never overlap and comments come in source order, so one forward pass
  // over both finds the declaration around each comment.
  const ranges = removed
    .map(({ statement }) => ({ start: statement.start ?? 0, end: statement.end ?? 0 }))
    .sort((a, b) => a.start - b.start)
  let next = 0
  for (const comment of comments) {
    const start = comment.start ?? 0
    const end = comment.end ?? start
    while (next < ranges.length && ranges[next].end < end) next++
    const inside = next < ranges.length && ranges[next].start <= start
    if (!inside && !carried.has(comment.start)) continue
    reporter.report(
      'W_COMMENT_MOVED',
      'This comment was on a const written where it is read; it moves to the nearest anchor on the next print.',
      { file, start, end },
      { hint: 'Put comments above a block, a param, or a wiring statement.' }
    )
  }
}
