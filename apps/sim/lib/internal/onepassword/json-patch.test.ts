import { describe, expect, it } from 'vitest'
import {
  applyOnePasswordPatch,
  isSafeOnePasswordPatch,
  MAX_PATCH_OPERATIONS,
  MAX_PATCH_PATH_DEPTH,
} from '@/lib/internal/onepassword/json-patch'

describe('applyOnePasswordPatch', () => {
  it('resolves array segments by 1Password ID before numeric index', () => {
    const item: Record<string, unknown> = {
      fields: [
        { id: '1', value: 'by-id' },
        { id: 'other', value: 'by-index' },
      ],
    }

    applyOnePasswordPatch(item, {
      op: 'replace',
      path: '/fields/1/value',
      value: 'updated-by-id',
    })

    expect(item.fields).toEqual([
      { id: '1', value: 'updated-by-id' },
      { id: 'other', value: 'by-index' },
    ])
  })

  it('supports append and remove operations', () => {
    const item: Record<string, unknown> = { tags: ['one'] }

    applyOnePasswordPatch(item, { op: 'add', path: '/tags/-', value: 'two' })
    applyOnePasswordPatch(item, { op: 'remove', path: '/tags/0' })

    expect(item.tags).toEqual(['two'])
  })

  it.each([
    { name: 'a missing field ID', op: 'replace', path: '/fields/missing-id/value' },
    { name: 'a missing array element', op: 'remove', path: '/fields/missing-id' },
    { name: 'an absent key', op: 'replace', path: '/title' },
    { name: 'removal of an absent key', op: 'remove', path: '/fields/0/label' },
    { name: 'a parent that is not a container', op: 'add', path: '/fields/0/value/x' },
    { name: 'an append that is not an add', op: 'replace', path: '/fields/-' },
  ] as const)('reports $name as missed and leaves the item unchanged', ({ op, path }) => {
    const item: Record<string, unknown> = { fields: [{ id: 'password', value: 'old' }] }

    expect(applyOnePasswordPatch(item, { op, path, value: 'new' })).toBe(false)
    expect(item).toEqual({ fields: [{ id: 'password', value: 'old' }] })
  })

  it('inserts an array add at its index rather than overwriting the element there', () => {
    const item: Record<string, unknown> = { tags: ['a', 'b'] }

    expect(applyOnePasswordPatch(item, { op: 'add', path: '/tags/0', value: 'first' })).toBe(true)
    expect(applyOnePasswordPatch(item, { op: 'add', path: '/tags/3', value: 'last' })).toBe(true)
    expect(applyOnePasswordPatch(item, { op: 'add', path: '/tags/9', value: 'x' })).toBe(false)
    expect(item.tags).toEqual(['first', 'a', 'b', 'last'])
  })

  it('resolves an add segment by ID before treating it as the array length', () => {
    const item: Record<string, unknown> = { fields: [{ id: '1', value: 'by-id' }] }

    expect(
      applyOnePasswordPatch(item, { op: 'add', path: '/fields/1', value: { id: 'new' } })
    ).toBe(true)
    expect(item.fields).toEqual([{ id: 'new' }, { id: '1', value: 'by-id' }])
  })

  it('appends a single field added at the fields array, as Connect does', () => {
    const item: Record<string, unknown> = { fields: [{ id: 'password', value: 'old' }] }
    const field = { label: 'API key', type: 'CONCEALED', value: 'secret' }

    expect(applyOnePasswordPatch(item, { op: 'add', path: '/fields', value: field })).toBe(true)
    expect(item.fields).toEqual([{ id: 'password', value: 'old' }, field])
  })

  it('adds a new key under an existing parent', () => {
    const item: Record<string, unknown> = { fields: [{ id: 'password', value: 'old' }] }

    expect(
      applyOnePasswordPatch(item, { op: 'add', path: '/fields/password/label', value: 'pw' })
    ).toBe(true)
    expect(item.fields).toEqual([{ id: 'password', value: 'old', label: 'pw' }])
  })
})

describe('prototype paths', () => {
  it.each(['/__proto__/polluted', '/constructor/prototype/polluted', '/fields/__proto__/polluted'])(
    'never writes through %s onto shared prototypes',
    (path) => {
      const item: Record<string, unknown> = { fields: [] }

      applyOnePasswordPatch(item, { op: 'add', path, value: 'yes' })

      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
      expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
    }
  )

  it('never walks into a property the item only inherits', () => {
    const shared: Record<string, unknown> = {}
    const item = Object.create({ section: shared }) as Record<string, unknown>

    applyOnePasswordPatch(item, { op: 'add', path: '/section/label', value: 'yes' })

    expect(shared).toEqual({})
  })

  it('refuses a patch whose path reaches a prototype', () => {
    expect(isSafeOnePasswordPatch([{ op: 'add', path: '/__proto__/polluted', value: 1 }])).toBe(
      false
    )
    expect(isSafeOnePasswordPatch([{ op: 'replace', path: '/title', value: 'ok' }])).toBe(true)
  })

  it.each(['test', 'copy', 'move', undefined])(
    'refuses a %s operation, which would otherwise be applied as a removal',
    (op) => {
      expect(isSafeOnePasswordPatch([{ op, path: '/title', value: 'keep' }])).toBe(false)
    }
  )
})

describe('patch bounds', () => {
  it.each([
    { name: 'no operations', operations: [] },
    { name: 'an empty path', operations: [{ op: 'replace', path: '', value: 1 }] },
    { name: 'the root path', operations: [{ op: 'replace', path: '/', value: 1 }] },
  ])('refuses a patch with $name', ({ operations }) => {
    expect(isSafeOnePasswordPatch(operations)).toBe(false)
  })

  it.each(['add', 'replace'])(
    'refuses a %s without a value, which would blank its target',
    (op) => {
      expect(isSafeOnePasswordPatch([{ op, path: '/fields/password/value' }])).toBe(false)
      expect(isSafeOnePasswordPatch([{ op, path: '/fields/password/value', value: '' }])).toBe(true)
      expect(isSafeOnePasswordPatch([{ op: 'remove', path: '/fields/password' }])).toBe(true)
    }
  )

  it('refuses a patch with more operations than the cap', () => {
    const operations = Array.from({ length: MAX_PATCH_OPERATIONS + 1 }, () => ({
      op: 'replace',
      path: '/title',
      value: 'x',
    }))
    expect(isSafeOnePasswordPatch(operations)).toBe(false)
    expect(isSafeOnePasswordPatch(operations.slice(0, MAX_PATCH_OPERATIONS))).toBe(true)
  })

  it('refuses a path deeper than the cap', () => {
    const deep = `/${Array.from({ length: MAX_PATCH_PATH_DEPTH + 1 }, () => 'a').join('/')}`
    const atCap = `/${Array.from({ length: MAX_PATCH_PATH_DEPTH }, () => 'a').join('/')}`
    expect(isSafeOnePasswordPatch([{ op: 'add', path: deep, value: 1 }])).toBe(false)
    expect(isSafeOnePasswordPatch([{ op: 'add', path: atCap, value: 1 }])).toBe(true)
  })
})
