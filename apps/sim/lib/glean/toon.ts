import { setRecordValue } from '@/lib/core/utils/records'

/**
 * Decodes TOON, the indented text format Glean's MCP tools answer in. It covers what Glean sends:
 * objects, `key[N]: a,b` arrays, `key[N]{a,b}:` tables and `key[N]:` lists. Every array states its
 * length, so an answer that was cut short is refused instead of read as a shorter one.
 */

export class ToonDecodeError extends Error {
  constructor(message: string, line: number) {
    super(`${message} (line ${line})`)
    this.name = 'ToonDecodeError'
  }
}

interface ToonLine {
  indent: number
  text: string
  number: number
}

const INDENT = 2
const QUOTED_KEY = '"(?:[^"\\\\]|\\\\.){0,500}"'
/** `key:`, `key[2]:` or `key[2]{a,b}:`, with the value that follows on the line. */
const FIELD = new RegExp(
  `^(${QUOTED_KEY}|[^\\s:"[{-][^:"[{]*)(?:\\[(\\d+)([|\\t])?\\](?:\\{(.*?)\\})?)?:(?: (.*))?$`,
  // Text can hold U+2028, which ends a line for a regular expression but not here.
  's'
)
const LIST_ITEM = /^-(?: (.*))?$/s
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
}

/**
 * Only spaces: any other whitespace at the edge of an unquoted value is part of it. Loops, because
 * `/ +$/` starts again at every space of a run, and a document can hold a very long one.
 */
function trimSpaces(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && text[start] === ' ') start++
  while (end > start && text[end - 1] === ' ') end--
  return text.slice(start, end)
}

function unquote(token: string, line: number): string {
  return token.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|.)/gs, (_match, escaped: string) => {
    if (escaped.length > 1) return String.fromCharCode(Number.parseInt(escaped.slice(1), 16))
    const character = ESCAPES[escaped]
    if (character === undefined) throw new ToonDecodeError('An unknown escape', line)
    return character
  })
}

/** Whether the first closing quote ends the token. A loop, because the token can be a whole file. */
function isWholeString(token: string): boolean {
  for (let index = 1; index < token.length; index++) {
    if (token[index] === '\\') index++
    else if (token[index] === '"') return index === token.length - 1
  }
  return false
}

function decodeScalar(token: string, line: number): string | number | boolean | null {
  if (token.startsWith('"')) {
    if (!isWholeString(token)) throw new ToonDecodeError('A quoted value does not end', line)
    return unquote(token, line)
  }
  if (token === 'null') return null
  if (token === 'true') return true
  if (token === 'false') return false
  if (NUMBER.test(token)) {
    const value = Number(token)
    // An identifier made only of digits would lose its last ones as a number.
    if (Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value
  }
  return token
}

/** Splits on the delimiter, except inside quotes. */
function splitCells(text: string, delimiter: string): string[] {
  const cells: string[] = []
  let start = 0
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const character = text[index]
    if (quoted && character === '\\') index++
    else if (character === '"') quoted = !quoted
    else if (character === delimiter && !quoted) {
      cells.push(trimSpaces(text.slice(start, index)))
      start = index + 1
    }
  }
  cells.push(trimSpaces(text.slice(start)))
  return cells
}

class ToonReader {
  private position = 0

  constructor(private readonly lines: readonly ToonLine[]) {}

  private get next(): ToonLine | undefined {
    return this.lines[this.position]
  }

  /** Reads fields at exactly `indent`, adding to `target`, until the text steps back out. */
  fields(indent: number, target: Record<string, unknown>): Record<string, unknown> {
    for (let line = this.next; line && line.indent >= indent; line = this.next) {
      if (line.indent > indent) throw new ToonDecodeError('Unexpected indentation', line.number)
      this.position++
      this.field(line.text, line.number, { fieldIndent: indent, parentIndent: indent }, target)
    }
    return target
  }

  /**
   * One field whose line is already taken. `parentIndent` is how far in its children must at least
   * be: for the field that opens a list item that is the hyphen, because Glean puts the rows of
   * such a field level with the item's other fields.
   */
  private field(
    text: string,
    number: number,
    at: { fieldIndent: number; parentIndent: number },
    target: Record<string, unknown>
  ): void {
    const match = FIELD.exec(text)
    if (!match) throw new ToonDecodeError('Expected a field', number)
    const [, rawKey, length, delimiter = ',', columns, rest = ''] = match
    const key = rawKey.startsWith('"') ? unquote(rawKey, number) : rawKey.trim()
    const value =
      length === undefined
        ? this.valueOrObject(rest, number, at.fieldIndent)
        : this.array(Number(length), delimiter, columns, rest, number, at.parentIndent)
    setRecordValue(target, key, value)
  }

  private valueOrObject(rest: string, number: number, fieldIndent: number): unknown {
    if (rest !== '') return decodeScalar(trimSpaces(rest), number)
    const child = this.next
    return child && child.indent > fieldIndent ? this.fields(child.indent, {}) : {}
  }

  private array(
    length: number,
    delimiter: string,
    columns: string | undefined,
    rest: string,
    number: number,
    parentIndent: number
  ): unknown[] {
    if (rest !== '') {
      const cells = splitCells(rest, delimiter)
      if (cells.length !== length) throw new ToonDecodeError('Wrong number of values', number)
      return cells.map((cell) => decodeScalar(cell, number))
    }
    if (length === 0) return []
    const names = columns === undefined ? undefined : splitCells(columns, delimiter)
    const childIndent = this.next?.indent ?? 0
    const entries: unknown[] = []
    while (entries.length < length) {
      const line = this.next
      if (!line || line.indent !== childIndent || line.indent <= parentIndent) {
        throw new ToonDecodeError('Fewer entries than stated', number)
      }
      this.position++
      entries.push(names ? this.row(line, names, delimiter) : this.item(line))
    }
    return entries
  }

  private row(line: ToonLine, names: string[], delimiter: string): Record<string, unknown> {
    const cells = splitCells(line.text, delimiter)
    if (cells.length !== names.length) {
      throw new ToonDecodeError('Wrong number of values', line.number)
    }
    return Object.fromEntries(
      names.map((name, index) => [
        name.startsWith('"') ? unquote(name, line.number) : name,
        decodeScalar(cells[index], line.number),
      ])
    )
  }

  private item(line: ToonLine): unknown {
    const match = LIST_ITEM.exec(line.text)
    if (!match) throw new ToonDecodeError('Expected a list item', line.number)
    const [, text = ''] = match
    if (text === '') return {}
    if (!FIELD.test(text)) return decodeScalar(text, line.number)
    const fieldIndent = line.indent + INDENT
    const item: Record<string, unknown> = {}
    this.field(text, line.number, { fieldIndent, parentIndent: line.indent }, item)
    return this.fields(fieldIndent, item)
  }
}

/** @throws {ToonDecodeError} If the text is not TOON, or ends before everything it announces. */
export function decodeToon(text: string): Record<string, unknown> {
  const lines = text.split('\n').flatMap((raw, index): ToonLine[] => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const trimmed = trimSpaces(line)
    if (trimmed === '') return []
    return [{ indent: line.search(/[^ ]/), text: trimmed, number: index + 1 }]
  })
  return new ToonReader(lines).fields(0, {})
}
