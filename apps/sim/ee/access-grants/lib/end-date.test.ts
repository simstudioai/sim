/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import {
  describeEnd,
  endsAtFromLastDay,
  hasEnded,
  lastDayFromEndsAt,
} from '@/ee/access-grants/lib/end-date'

/**
 * End dates are calendar days with no timezone, so these hold in every runner timezone; run under
 * `TZ=America/Los_Angeles` or `TZ=Asia/Tokyo` they catch a day read in local time.
 */
describe('end dates', () => {
  it('stores a last day as midnight UTC at the start of the next day, whatever the timezone', () => {
    expect(endsAtFromLastDay('2027-01-05')).toBe('2027-01-06T00:00:00.000Z')
  })

  it('reads a stored end back as the same last day', () => {
    expect(lastDayFromEndsAt('2027-01-06T00:00:00.000Z')).toBe('2027-01-05')
    expect(describeEnd('2027-01-06T00:00:00.000Z', '')).toBe('Until Jan 5, 2027')
  })

  it.each([
    ['2026-12-31', 'year end'],
    ['2027-02-28', 'month end'],
    ['2027-03-14', 'a day clocks go forward'],
    ['2027-11-07', 'a day clocks go back'],
  ])('round-trips %s (%s)', (day) => {
    expect(lastDayFromEndsAt(endsAtFromLastDay(day))).toBe(day)
  })

  it('treats access as ended once its end has passed', () => {
    const now = new Date('2027-01-05T12:00:00.000Z')
    expect(hasEnded(endsAtFromLastDay('2027-01-04'), now)).toBe(true)
    expect(hasEnded(endsAtFromLastDay('2027-01-05'), now)).toBe(false)
  })
})
