import { describe, expect, it } from 'vitest'
import { savedInputShowsChanges } from '@/lib/logs/execution/saved-input-marks'

describe('savedInputShowsChanges', () => {
  it.each([
    ['a string the log cut', { note: `${'x'.repeat(10)}... [truncated 5000 chars]` }],
    ['a value under a key-like name', { apiKey: '[REDACTED]' }],
    ['file bytes the log dropped', [{ base64: '[TRUNCATED]' }]],
    ['a file kept without its storage key', { attachment: { id: 'f', name: 'a.pdf', url: '/f' } }],
  ])('reports %s, so a retry never sends the saved copy', (_label, input) => {
    expect(savedInputShowsChanges(input)).toBe(true)
  })

  it('passes input the log keeps whole', () => {
    expect(savedInputShowsChanges({ order: 42, items: ['a', 'b'], note: 'truncated' })).toBe(false)
  })
})
