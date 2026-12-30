import { describe, expect, it } from 'vitest'
import { formatLowerBound, getTimezoneAbbreviation } from './formatting.js'

describe('getTimezoneAbbreviation', () => {
  it('resolves a valid IANA timezone outside the hardcoded map via Intl instead of the raw string', () => {
    const result = getTimezoneAbbreviation('Europe/Berlin', new Date('2023-01-15'))
    expect(result).not.toBe('Europe/Berlin')
  })

  it('names standard time on a winter day that is not January 1', () => {
    expect(getTimezoneAbbreviation('America/New_York', new Date('2026-02-15T15:00:00Z'))).toBe(
      'EST'
    )
    expect(getTimezoneAbbreviation('America/New_York', new Date('2026-07-15T15:00:00Z'))).toBe(
      'EDT'
    )
  })

  it('names daylight time in the southern hemisphere, where it falls in January', () => {
    expect(getTimezoneAbbreviation('Australia/Sydney', new Date('2026-01-15T00:00:00Z'))).toBe(
      'AEDT'
    )
    expect(getTimezoneAbbreviation('Australia/Sydney', new Date('2026-07-15T00:00:00Z'))).toBe(
      'AEST'
    )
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
