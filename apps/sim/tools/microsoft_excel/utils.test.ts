import { describe, expect, it } from 'vitest'
import { parseGraphErrorMessage } from '@/tools/microsoft_excel/utils'

describe('parseGraphErrorMessage', () => {
  it('walks nested innerError chain (lowercase spec form)', () => {
    const body = JSON.stringify({
      error: {
        message: 'Outer message.',
        innererror: {
          message: 'Middle message.',
          innererror: { message: 'Innermost message.' },
        },
      },
    })
    expect(parseGraphErrorMessage(500, 'Internal Server Error', body)).toBe(
      'Outer message. — Middle message. — Innermost message.'
    )
  })

  it('appends details[].message entries', () => {
    const body = JSON.stringify({
      error: {
        message: 'Multiple problems.',
        details: [{ message: 'Cell A1 invalid.' }, { message: 'Cell B2 invalid.' }],
      },
    })
    expect(parseGraphErrorMessage(400, 'Bad Request', body)).toBe(
      'Multiple problems. — Cell A1 invalid. — Cell B2 invalid.'
    )
  })

  it('handles deeply nested chain without infinite loop', () => {
    let nested: Record<string, unknown> = { message: 'leaf' }
    for (let i = 0; i < 50; i++) {
      nested = { message: `level-${i}`, innerError: nested }
    }
    const body = JSON.stringify({ error: nested })
    const result = parseGraphErrorMessage(500, 'Internal Server Error', body)
    // Should include outer plus capped nested messages, not blow up.
    expect(result.startsWith('level-49')).toBe(true)
  })

  it('deduplicates identical inner messages', () => {
    const body = JSON.stringify({
      error: {
        message: 'Same message.',
        innerError: { message: 'Same message.' },
      },
    })
    expect(parseGraphErrorMessage(400, 'Bad Request', body)).toBe('Same message.')
  })
})
