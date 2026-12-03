import { describe, expect, it } from 'vitest'
import { stableStringify } from './hash'
import { mulberry32 } from './random.test-helpers'

/**
 * The pre-optimization `stableStringify`, frozen. Hashes are persisted, so
 * the fast path must produce these exact bytes, and throw where this throws, for every generated input.
 */
function referenceStringify(value: unknown, ancestors = new Set<object>()): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('non-finite')
      return JSON.stringify(value)
    case 'string':
      return JSON.stringify(value)
    case 'object':
      break
    default:
      throw new TypeError('unsupported type')
  }
  if (ancestors.has(value)) throw new TypeError('cyclic')
  ancestors.add(value)
  let text: string
  if (Array.isArray(value)) {
    const items: string[] = []
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index]
      if (item === undefined) throw new TypeError('undefined in array')
      items.push(referenceStringify(item, ancestors))
    }
    text = `[${items.join(',')}]`
  } else {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('non-plain')
    const entries: Array<[string, unknown]> = Object.entries(value)
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const fields: string[] = []
    for (const [key, field] of entries) {
      if (field !== undefined)
        fields.push(`${JSON.stringify(key)}:${referenceStringify(field, ancestors)}`)
    }
    text = `{${fields.join(',')}}`
  }
  ancestors.delete(value)
  return text
}

function outcome(serialize: (value: unknown) => string, value: unknown): string {
  try {
    return `ok:${serialize(value)}`
  } catch (error) {
    return error instanceof TypeError ? 'TypeError' : `unexpected:${String(error)}`
  }
}

const KEY_POOL = [
  '',
  'a',
  'B',
  '_',
  'id',
  'subBlocks',
  '10',
  '2',
  '-1',
  '1e3',
  '__proto__',
  'constructor',
  ' ',
  '~',
  '/',
  '\u007f',
  'é',
  'e\u0301',
  '😀',
  '\uD800',
  '\uDC00',
  'tab\there',
  'quote"d',
  'back\\slash',
  '\u0000',
  '\u001f',
  '\u2028',
]

const NUMBERS = [
  0,
  -0,
  1.5,
  -2e-7,
  1e21,
  2 ** 53,
  Number.MAX_VALUE,
  Number.NaN,
  Number.NEGATIVE_INFINITY,
]

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)]
}

/** A random JSON-ish value that sometimes holds something `stableStringify` must reject. */
function randomValue(next: () => number, depth: number): unknown {
  switch (Math.floor(next() * (depth > 3 ? 6 : 9))) {
    case 0:
      return null
    case 1:
      return next() < 0.5
    case 2:
      return next() < 0.5 ? pick(next, NUMBERS) : Math.floor(next() * 1e6)
    case 3:
      return pick(next, KEY_POOL)
    case 4:
      return String.fromCharCode(Math.floor(next() * 0xffff), Math.floor(next() * 0xffff))
    case 5:
      return next() < 0.05 ? () => 1 : `k${Math.floor(next() * 1000)}`
    case 6: {
      const items: unknown[] = []
      const length = Math.floor(next() * 5)
      for (let index = 0; index < length; index++) items.push(randomValue(next, depth + 1))
      if (next() < 0.03) items.push(undefined)
      if (next() < 0.03) items.length += 1
      return items
    }
    default: {
      const record: Record<string, unknown> = next() < 0.1 ? Object.create(null) : {}
      const size = Math.floor(next() * 6)
      for (let index = 0; index < size; index++) {
        const key = next() < 0.6 ? pick(next, KEY_POOL) : randomValue(next, 9)
        // Defined, not assigned: assigning `__proto__` would set the prototype, not an own key.
        Object.defineProperty(record, String(key), {
          value: next() < 0.1 ? undefined : randomValue(next, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }
      return record
    }
  }
}

describe('stableStringify', () => {
  it('serializes objects the same whatever their key order, at every depth', () => {
    const a = { b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }
    const b = { a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }
    expect(stableStringify(a)).toBe('{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}')
    expect(stableStringify(b)).toBe(stableStringify(a))
  })

  it('orders keys by code unit, not by locale', () => {
    expect(stableStringify({ b: 1, B: 2, a: 3, _: 4 })).toBe('{"B":2,"_":4,"a":3,"b":1}')
  })

  it('keeps array order and drops undefined object fields', () => {
    expect(stableStringify({ list: [3, 1, 2], gone: undefined })).toBe('{"list":[3,1,2]}')
  })

  it('escapes lone surrogates so distinct strings never collide', () => {
    expect(stableStringify('\uD800')).not.toBe(stableStringify('\uD801'))
    expect(stableStringify('\uD800')).toBe('"\\ud800"')
  })

  it('rejects values JSON cannot represent instead of guessing', () => {
    expect(() => stableStringify({ n: Number.NaN })).toThrow(TypeError)
    expect(() => stableStringify([Number.POSITIVE_INFINITY])).toThrow(TypeError)
    expect(() => stableStringify([undefined])).toThrow(TypeError)
    // A hole is `undefined` too; skipping it would hash `[,]` as `[]`.
    const trailingHole = [1]
    trailingHole.length = 2
    expect(() => stableStringify(new Array(1))).toThrow(TypeError)
    expect(() => stableStringify(trailingHole)).toThrow(TypeError)
    expect(() => stableStringify({ f: () => 1 })).toThrow(TypeError)
    expect(() => stableStringify(BigInt(1))).toThrow(TypeError)
    expect(() => stableStringify(new Date(0))).toThrow(TypeError)
  })

  it('rejects cycles but allows a shared object reached twice', () => {
    const shared = { x: 1 }
    expect(stableStringify({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}')
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(() => stableStringify(cyclic)).toThrow(TypeError)
  })

  it('matches the reference serializer byte for byte, including where it throws', () => {
    const next = mulberry32(20261203)
    let serialized = 0
    for (let round = 0; round < 20_000; round++) {
      const value = randomValue(next, 0)
      const expected = outcome(referenceStringify, value)
      const actual = outcome(stableStringify, value)
      if (actual !== expected) expect(actual, `seed 20261203, round ${round}`).toBe(expected)
      if (expected.startsWith('ok:')) serialized++
    }
    expect(serialized).toBeGreaterThan(15_000)
  })
})
