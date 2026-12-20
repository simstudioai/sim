/**
 * Grant end dates as people pick them: a last day of access, as a calendar date with no timezone.
 * The API stores the instant access ends, which is midnight UTC at the start of the following day,
 * so two admins anywhere store the same instant for the same day, and the day reads back the same.
 */

const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

/** The instant access ends for a last day (`YYYY-MM-DD`): the start of the next day, in UTC. */
export function endsAtFromLastDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString()
}

/** The last day (`YYYY-MM-DD`) a stored end leaves access on. */
export function lastDayFromEndsAt(endsAt: string): string {
  return new Date(new Date(endsAt).getTime() - 1).toISOString().slice(0, 10)
}

/** Today as a UTC day (`YYYY-MM-DD`), the day an end picked now is counted from. */
export function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Whether access with this end has already ended. */
export function hasEnded(endsAt: string, now: Date = new Date()): boolean {
  return new Date(endsAt).getTime() <= now.getTime()
}

/** How long access lasts, in words: `Until Jan 5, 2027`, `Ended`, or `none` when it does not end. */
export function describeEnd(endsAt: string | null, none = 'No end date'): string {
  if (!endsAt) return none
  if (hasEnded(endsAt)) return 'Ended'
  return `Until ${DAY_FORMAT.format(new Date(new Date(endsAt).getTime() - 1))}`
}
