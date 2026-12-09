import { describe, expect, it } from 'vitest'
import {
  buildAllDayRange,
  buildGraphEventDateTime,
  DEFAULT_OUTLOOK_TIME_ZONE,
  isDateOnly,
  normalizeAttendees,
} from '@/tools/outlook/calendar-utils'

describe('date-only detection', () => {
  it('matches only a bare YYYY-MM-DD', () => {
    expect(isDateOnly('2025-06-03')).toBe(true)
    expect(isDateOnly('  2025-06-03  ')).toBe(true)
    expect(isDateOnly(undefined)).toBe(false)
    expect(isDateOnly('2025-06-03T10:00:00Z')).toBe(false)
    // Lacks a `T` but carries a time — must not be mistaken for an all-day bound, or the
    // time would be discarded and the value would build as `... 10:00T00:00:00`.
    expect(isDateOnly('2025-06-03 10:00')).toBe(false)
  })

  it('normalizes a space-separated datetime instead of mangling it', () => {
    expect(buildGraphEventDateTime('2025-06-03 10:00')).toEqual({
      dateTime: '2025-06-03T10:00',
      timeZone: 'UTC',
    })
    expect(buildGraphEventDateTime('2025-06-03 10:00:30', 'America/Los_Angeles')).toEqual({
      dateTime: '2025-06-03T10:00:30',
      timeZone: 'America/Los_Angeles',
    })
  })
})

describe('buildGraphEventDateTime', () => {
  it('treats a date-only value as an all-day midnight start in the given zone', () => {
    expect(buildGraphEventDateTime('2025-06-03', 'America/Los_Angeles')).toEqual({
      dateTime: '2025-06-03T00:00:00',
      timeZone: 'America/Los_Angeles',
    })
  })

  it('keeps a naive datetime as wall-clock time in the provided zone', () => {
    expect(buildGraphEventDateTime('2025-06-03T10:00:00', 'America/New_York')).toEqual({
      dateTime: '2025-06-03T10:00:00',
      timeZone: 'America/New_York',
    })
  })

  it('converts a Z-suffixed datetime to an offset-less UTC value', () => {
    expect(buildGraphEventDateTime('2025-06-03T10:00:00Z')).toEqual({
      dateTime: '2025-06-03T10:00:00',
      timeZone: 'UTC',
    })
  })

  it('converts an offset datetime to the equivalent UTC instant', () => {
    // 10:00 at -08:00 is 18:00 UTC
    expect(buildGraphEventDateTime('2025-06-03T10:00:00-08:00')).toEqual({
      dateTime: '2025-06-03T18:00:00',
      timeZone: 'UTC',
    })
  })
})

describe('buildAllDayRange', () => {
  it('advances a same-day end to the next day (exclusive end) at midnight', () => {
    expect(buildAllDayRange('2025-06-03', '2025-06-03', 'America/Los_Angeles')).toEqual({
      start: { dateTime: '2025-06-03T00:00:00', timeZone: 'America/Los_Angeles' },
      end: { dateTime: '2025-06-04T00:00:00', timeZone: 'America/Los_Angeles' },
    })
  })

  it('preserves an already-multi-day range and strips any time component', () => {
    expect(buildAllDayRange('2025-06-03T09:30:00', '2025-06-05T14:00:00')).toEqual({
      start: { dateTime: '2025-06-03T00:00:00', timeZone: DEFAULT_OUTLOOK_TIME_ZONE },
      end: { dateTime: '2025-06-05T00:00:00', timeZone: DEFAULT_OUTLOOK_TIME_ZONE },
    })
  })

  it('advances across a month boundary', () => {
    expect(buildAllDayRange('2025-06-30', '2025-06-30').end.dateTime).toBe('2025-07-01T00:00:00')
  })
})

describe('normalizeAttendees', () => {
  it('drops empty entries', () => {
    expect(normalizeAttendees('a@x.com,,\n , b@y.com')).toEqual([
      { emailAddress: { address: 'a@x.com' }, type: 'required' },
      { emailAddress: { address: 'b@y.com' }, type: 'required' },
    ])
  })
})
