import { describe, expect, it } from 'vitest'
import { safeUrlPathSegment } from '@/tools/url-path'

const ORIGIN = 'https://api.example.com'

/**
 * Vectors that must be REJECTED outright — no encoding neutralizes them.
 */
const SEGMENT_REJECTED = ['..', '.', '  ..  ', 'a/../../b', '\\..\\..', '', '   '] as const

/**
 * Vectors that must NOT throw because `encodeURIComponent` turns them into
 * literal names (`%` and `?` are escaped), leaving the path shape intact.
 */
const NEUTRALIZED = ['%2e%2e', '..%2f..', 'x?foo=attacker'] as const

describe('safeUrlPathSegment', () => {
  it.concurrent.each(SEGMENT_REJECTED)('rejects %j', (value) => {
    expect(() => safeUrlPathSegment(value, 'table')).toThrow(/table/)
  })

  it.concurrent.each(NEUTRALIZED)('neutralizes %j into one literal segment', (value) => {
    const built = `${ORIGIN}/rest/v1/${safeUrlPathSegment(value, 'table')}?select=*`
    const url = new URL(built)
    const segments = url.pathname.split('/')

    expect(segments).toHaveLength(4)
    expect(segments[0]).toBe('')
    expect(segments[1]).toBe('rest')
    expect(segments[2]).toBe('v1')
    expect(decodeURIComponent(segments[3])).toBe(value)
    expect(url.searchParams.get('foo')).toBeNull()
    expect(url.searchParams.get('select')).toBe('*')
  })

  it.concurrent.each([
    'my-file.v2.txt',
    '..foo',
    'foo..',
    'users',
    '3f1c9a1e-6f27-4b2e-9b0f-2a1d4e5c6b7a',
  ])('preserves %j byte-identically', (value) => {
    const built = `${ORIGIN}/rest/v1/${safeUrlPathSegment(value, 'table')}`
    const segments = new URL(built).pathname.split('/')

    expect(segments).toHaveLength(4)
    expect(decodeURIComponent(segments[3])).toBe(value)
  })

  it.concurrent('trims surrounding whitespace', () => {
    expect(safeUrlPathSegment('  users  ', 'table')).toBe('users')
  })

  it.concurrent('keeps surrounding whitespace when asked to preserve it', () => {
    expect(safeUrlPathSegment(' doc-1 ', 'id', { preserveWhitespace: true })).toBe('%20doc-1%20')
    expect(() => safeUrlPathSegment('..', 'id', { preserveWhitespace: true })).toThrow(/id/)
    expect(() => safeUrlPathSegment('   ', 'id', { preserveWhitespace: true })).toThrow(/id/)
    const asRawUrl = { preserveWhitespace: true, stripTabsAndNewlines: true }
    expect(safeUrlPathSegment('coll\n', 'id', asRawUrl)).toBe('coll')
    expect(safeUrlPathSegment('\tco\r\nll', 'id', asRawUrl)).toBe('coll')
    expect(safeUrlPathSegment('a b', 'id', asRawUrl)).toBe('a%20b')
    expect(() => safeUrlPathSegment('.\n.', 'id', asRawUrl)).toThrow(/traversal/)
    expect(safeUrlPathSegment('a\nb', 'id', { preserveWhitespace: true })).toBe('a%0Ab')
  })
})

describe('non-string inputs', () => {
  it.concurrent('applies the dot-segment guard to a coerced value too', () => {
    expect(() => safeUrlPathSegment({ toString: () => '..' } as unknown as string, 'id')).toThrow(
      /id/
    )
  })
})

/**
 * The coercion is deliberately narrow. It exists so an id the caller genuinely
 * supplied as a JSON number is not reported as missing, and it must not be a
 * general `String(value)` — that turns a wrong-shaped value into a plausible
 * but wrong path segment instead of a clean, named error.
 */
describe('coercion boundary', () => {
  it.concurrent.each([
    ['string', 'abc', 'abc'],
    ['zero', 0, '0'],
    ['negative', -7, '-7'],
    ['decimal', 1.5, '1.5'],
    ['bigint', 42n, '42'],
    ['large safe integer', 9007199254740991, '9007199254740991'],
  ] as const)('accepts the %s as the expected string', (_label, value, expected) => {
    expect(safeUrlPathSegment(value as never, 'id')).toBe(expected)
  })

  it.concurrent.each([
    ['plain object', {}],
    ['populated object', { a: 1 }],
    ['Map', new Map()],
    ['null-prototype object', Object.create(null)],
    ['true', true],
    ['false', false],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['array', [1, 2]],
    ['Date', new Date(0)],
    ['symbol', Symbol('s')],
    ['exponential number', 1e21],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 2],
    ['snowflake-sized id parsed as a number', Number('1234567890123456789')],
    ['function', () => 'x'],
  ] as const)('rejects the %s with an error naming the param', (_label, value) => {
    let thrown: unknown = null
    try {
      safeUrlPathSegment(value as never, 'objectId')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toContain('objectId')
    expect((thrown as Error).message).not.toContain('[object')
    expect((thrown as Error).message).not.toMatch(/No default value/)
  })

  /**
   * `null` and `undefined` keep reporting *"is required"* — the distinction
   * between "you sent nothing" and "you sent the wrong kind of thing" is what
   * makes the error actionable.
   */
  it.concurrent.each([
    ['null', null],
    ['undefined', undefined],
  ] as const)('keeps the required error for %s rather than the invalid-value one', (_l, value) => {
    expect(() => safeUrlPathSegment(value as never, 'objectId')).toThrow(/objectId is required/)
  })
})

/**
 * `JSON.parse` accepts a lone-surrogate escape (`"\ud83d"`, a truncated emoji
 * from an LLM tool call), so an unpaired surrogate reaches the guard as an
 * ordinary string that every other check passes. `encodeURIComponent` throws a
 * bare `URIError` on it, which loses the parameter name this module promises
 * every failure carries.
 */
describe('lone surrogates', () => {
  const LONE_SURROGATES = [
    JSON.parse('{"v":"dpl_\\ud83d"}').v,
    JSON.parse('{"v":"\\udc4d_tail"}').v,
    JSON.parse('{"v":"a\\ud800b"}').v,
  ] as const

  it.concurrent.each(LONE_SURROGATES)("rejects %j with this module's named error", (value) => {
    let thrown: unknown = null
    try {
      safeUrlPathSegment(value, 'deploymentId')
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).not.toBeInstanceOf(URIError)
    expect((thrown as Error).message).toContain('deploymentId')
  })

  it.concurrent('keeps a WELL-PAIRED surrogate working', () => {
    expect(safeUrlPathSegment('dpl_😀', 'deploymentId')).toBe(`dpl_${encodeURIComponent('😀')}`)
  })
})
