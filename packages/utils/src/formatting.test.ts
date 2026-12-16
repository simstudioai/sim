import { describe, expect, it } from 'vitest'
import { formatLowerBound, getTimezoneAbbreviation } from './formatting.js'

describe('getTimezoneAbbreviation', () => {
  it('resolves a valid IANA timezone outside the hardcoded map via Intl instead of the raw string', () => {
    const result = getTimezoneAbbreviation('Europe/Berlin', new Date('2023-01-15'))
    expect(result).not.toBe('Europe/Berlin')
  })
})

describe('formatLowerBound', () => {
  it('keeps counts under 100 exact', () => {
    expect(formatLowerBound(0)).toBe('0+')
    expect(formatLowerBound(66)).toBe('66+')
  })

  it('rounds down to two significant figures, never up', () => {
    expect(formatLowerBound(999)).toBe('990+')
    expect(formatLowerBound(5499)).toBe('5,400+')
  })
})
