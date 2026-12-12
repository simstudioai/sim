import { describe, expect, it } from 'vitest'
import {
  savedInputShowsChanges,
  savedOutputShowsMasking,
} from '@/lib/logs/execution/saved-value-marks'

describe('savedInputShowsChanges', () => {
  it.each([
    ['a string the log cut', { note: `${'x'.repeat(10)}... [truncated 5000 chars]` }],
    ['a value under a key-like name', { apiKey: '[REDACTED]' }],
    ['file bytes the log dropped', [{ base64: '[TRUNCATED]' }]],
    ['a file kept without its storage key', { attachment: { id: 'f', name: 'a.pdf', url: '/f' } }],
    ['a masked value', { email: '<EMAIL_ADDRESS>' }],
  ])('reports %s, so a retry never sends the saved copy', (_label, input) => {
    expect(savedInputShowsChanges(input)).toBe(true)
  })

  it('passes input the log keeps whole', () => {
    expect(savedInputShowsChanges({ order: 42, items: ['a', 'b'], note: 'truncated' })).toBe(false)
  })
})

describe('savedOutputShowsMasking', () => {
  it('reports an output masking replaced, so a restart never reuses it', () => {
    expect(savedOutputShowsMasking({ body: 'Write to <EMAIL_ADDRESS> today' })).toBe(true)
  })

  it('reports an output stored outside the log, whose masking it cannot see', () => {
    const storedElsewhere = {
      __simLargeValueRef: true,
      version: 1,
      id: 'lv_abcdefghijkl',
      kind: 'string',
      size: 9_000_000,
      preview: 'Dear customer',
    }
    expect(savedOutputShowsMasking({ body: storedElsewhere })).toBe(true)
  })

  it('passes an output holding a file, which the log keeps whole', () => {
    expect(savedOutputShowsMasking({ file: { id: 'f', name: 'a.pdf', url: '/f', key: 'k' } })).toBe(
      false
    )
  })
})
