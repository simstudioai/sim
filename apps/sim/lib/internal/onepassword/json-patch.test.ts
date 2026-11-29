import { describe, expect, it } from 'vitest'
import {
  applyOnePasswordPatch,
  isSafeOnePasswordPatch,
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
