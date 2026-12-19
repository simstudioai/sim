/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { endsAtFromLastDay, hasEnded, lastDayFromEndsAt } from '@/ee/access-grants/lib/end-date'

/**
 * Expectations are built from local dates, so they hold in the runner's own timezone; outside UTC
 * they catch reading `YYYY-MM-DD` as a UTC day.
 */
describe('end dates', () => {
  it('keeps access through the whole picked day, ending at the next local midnight', () => {
    expect(endsAtFromLastDay('2027-01-05')).toBe(new Date(2027, 0, 6).toISOString())
  })

  it('shows the day a stored end leaves access on, not the day it ends at midnight', () => {
    expect(lastDayFromEndsAt(new Date(2027, 0, 6).toISOString())).toBe('2027-01-05')
  })

  it.each([
    ['2026-12-31', 'year end'],
    ['2027-02-28', 'month end'],
    ['2027-03-13', 'the day before US clocks go forward'],
    ['2027-11-06', 'the day before US clocks go back'],
  ])('round-trips %s (%s)', (day) => {
    expect(lastDayFromEndsAt(endsAtFromLastDay(day))).toBe(day)
  })

  it('treats a last day before today as ended and today as not', () => {
    const now = new Date(2027, 0, 5, 12)
    expect(hasEnded(endsAtFromLastDay('2027-01-04'), now)).toBe(true)
    expect(hasEnded(endsAtFromLastDay('2027-01-05'), now)).toBe(false)
  })
})
