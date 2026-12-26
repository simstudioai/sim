import { isRecordLike } from '@sim/utils/object'

/** `{name}` or `{name:format}`; braces around anything else are ordinary text. */
const PLACEHOLDER = /\{([A-Za-z_][\w$.-]*)(?::([a-z]+\d*))?\}/g
const ONLY_PLACEHOLDER = /^\{([A-Za-z_][\w$.-]*)(?::([a-z]+\d*))?\}$/
const NUMBERED_FORMAT = /^(max|segment)([1-9]\d{0,3})$/
const PLAIN_FORMATS = new Set(['date', 'epoch', 'epochms', 'doubled'])

export type Lookup = (name: string) => unknown

function followPath(start: unknown, path: string): { value?: unknown; lacking: boolean } {
  let value = start
  for (const key of path ? path.split('.') : []) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value)
      } catch {
        return { lacking: true }
      }
    }
    if (value === undefined || value === null) return { lacking: false }
    if (Array.isArray(value)) {
      if (!/^\d+$/.test(key)) return { lacking: true }
      value = value[Number(key)]
    } else if (isRecordLike(value) && Object.hasOwn(value, key)) value = value[key]
    else return { lacking: true }
  }
  return { value: value ?? undefined, lacking: false }
}

/** Reads a dotted path. Text holding JSON is read as JSON, which some servers nest in a field. */
export function readPath(value: unknown, path: string): unknown {
  return followPath(value, path).value
}

/** Whether the value has no such field at all, rather than a blank one. */
export function lacksPath(value: unknown, path: string): boolean {
  return followPath(value, path).lacking
}

/** Placeholders anywhere in the value, in order. */
export function placeholders(value: unknown): { name: string; format?: string }[] {
  if (typeof value === 'string')
    return [...value.matchAll(PLACEHOLDER)].map(([, name = '', format]) => ({
      name,
      ...(format ? { format } : {}),
    }))
  if (Array.isArray(value)) return value.flatMap(placeholders)
  return isRecordLike(value) ? Object.values(value).flatMap(placeholders) : []
}

/** The names of placeholders the lookup has no usable value for. */
export function unfilled(value: unknown, lookup: Lookup): string[] {
  return placeholders(value)
    .filter(({ name, format }) => formatted(lookup(name), format, name) === undefined)
    .map(({ name }) => name)
}

export function isKnownFormat(format: string) {
  return PLAIN_FORMATS.has(format) || NUMBERED_FORMAT.test(format)
}

/** Filters that end before their time, so a whole day has to end after it to lose nothing. */
const ENDS = new Set(['endDate', 'modifiedBefore'])
const DAY_MS = 24 * 60 * 60 * 1000

function formatted(value: unknown, format: string | undefined, name: string): unknown {
  if (value === undefined || value === null || value === '') return undefined
  if (!format || format === 'doubled') return value
  if (format === 'date' || format === 'epoch' || format === 'epochms') {
    const time = Date.parse(String(value))
    if (!Number.isFinite(time)) return undefined
    if (format === 'date') {
      const day = ENDS.has(name) ? Math.ceil(time / DAY_MS) * DAY_MS : time
      return new Date(day).toISOString().slice(0, 10)
    }
    return format === 'epoch' ? Math.floor(time / 1000) : time
  }
  const [, kind, digits] = NUMBERED_FORMAT.exec(format) ?? []
  const number = Number(digits)
  if (kind === 'max') return Math.min(Number(value), number)
  if (kind === 'segment' && URL.canParse(String(value))) {
    const segment = new URL(String(value)).pathname.split('/').filter(Boolean)[number - 1]
    return segment === undefined ? undefined : decodeSegment(segment)
  }
  return undefined
}

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))

/** Keeps typed words from closing the quotes a query language puts around them. */
function escapeInside(quote: string, text: string, format: string | undefined) {
  const line = text.replace(/[\r\n]+/g, ' ')
  if (format === 'doubled') return line.replaceAll(quote, quote + quote)
  return line.replace(/\\/g, '\\\\').replaceAll(quote, `\\${quote}`)
}

/** The quote still open just before `end`, if any. */
function openQuote(text: string, end: number): string | undefined {
  let quote: string | undefined
  for (let index = 0; index < end; index++) {
    const character = text[index]
    if (character === '\\') index++
    else if (quote ? character === quote : character === '"' || character === "'")
      quote = quote ? undefined : character
  }
  return quote
}

/**
 * Fills a value's placeholders. Undefined when a placeholder has no value, so the argument holding
 * it is left out rather than sent empty.
 */
export function fillTemplate(value: unknown, lookup: Lookup): unknown {
  if (typeof value === 'string') {
    const only = ONLY_PLACEHOLDER.exec(value)
    if (only) return formatted(lookup(only[1] ?? ''), only[2], only[1] ?? '')
    let missing = false
    const filled = value.replace(
      PLACEHOLDER,
      (_, name: string, format: string | undefined, offset: number) => {
        const found = formatted(lookup(name), format, name)
        if (found === undefined) {
          missing = true
          return ''
        }
        const quote = openQuote(value, offset)
        return quote ? escapeInside(quote, asText(found), format) : asText(found)
      }
    )
    return missing ? undefined : filled
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => fillTemplate(item, lookup))
      .filter((item) => item !== undefined)
    return value.length && !items.length ? undefined : items
  }
  if (isRecordLike(value)) {
    const entries = Object.entries(value).flatMap(([key, item]) => {
      const filled = fillTemplate(item, lookup)
      return filled === undefined ? [] : [[key, filled] as const]
    })
    return Object.keys(value).length && !entries.length ? undefined : Object.fromEntries(entries)
  }
  return value
}

/** The paths a result field reads. */
export function fieldPaths(field: string | undefined): string[] {
  if (!field) return []
  const names = placeholders(field).map(({ name }) => name)
  return names.length ? names : [field]
}

/** A result field: a path, or text built from `{path}` placeholders. */
export function readField(field: string | undefined, lookup: Lookup): string | undefined {
  if (!field) return undefined
  const value = placeholders(field).length ? fillTemplate(field, lookup) : lookup(field)
  if (value === undefined || value === null) return undefined
  return asText(value).trim() || undefined
}
