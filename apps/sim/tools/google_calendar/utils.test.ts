import { describe, expect, it } from 'vitest'
import { normalizeAttendees } from '@/tools/google_calendar/utils'

describe('normalizeAttendees', () => {
  it("keeps the guests of another event's attendees output", () => {
    expect(
      normalizeAttendees([
        { email: 'a@example.com', responseStatus: 'accepted' },
        { email: 'b@example.com', displayName: 'B' },
      ])
    ).toEqual([{ email: 'a@example.com' }, { email: 'b@example.com' }])
  })

  it('keeps an optional guest optional', () => {
    expect(
      normalizeAttendees([{ email: 'a@example.com', optional: true, responseStatus: 'accepted' }])
    ).toEqual([{ email: 'a@example.com', optional: true }])
  })

  it('reads a list that arrives as JSON text', () => {
    expect(normalizeAttendees('["a@example.com","b@example.com"]')).toEqual([
      { email: 'a@example.com' },
      { email: 'b@example.com' },
    ])
  })

  it('skips entries with no email instead of throwing', () => {
    expect(normalizeAttendees([null, { displayName: 'Room' }, 'a@example.com'])).toEqual([
      { email: 'a@example.com' },
    ])
  })
})
