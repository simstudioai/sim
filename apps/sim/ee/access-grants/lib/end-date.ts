import { formatDate } from '@sim/utils/formatting'

/**
 * Grant end dates as people pick them: a last day of access, in their own timezone. The API
 * stores the instant access ends, which is the start of the following local day.
 */

function parseDay(day: string): [number, number, number] {
  const [year, month, date] = day.split('-').map(Number)
  return [year, month - 1, date]
}

function formatDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** The instant access ends for a last day (`YYYY-MM-DD`): midnight at the start of the next day. */
export function endsAtFromLastDay(day: string): string {
  const [year, month, date] = parseDay(day)
  return new Date(year, month, date + 1).toISOString()
}

/** The last local day (`YYYY-MM-DD`) a stored end leaves access on. */
export function lastDayFromEndsAt(endsAt: string): string {
  return formatDay(new Date(new Date(endsAt).getTime() - 1))
}

/** Whether access with this end has already ended. */
export function hasEnded(endsAt: string, now: Date = new Date()): boolean {
  return new Date(endsAt).getTime() <= now.getTime()
}

/** A stored end as the last day of access, such as `Jan 5, 2027`. */
function formatLastDay(endsAt: string): string {
  const [year, month, date] = parseDay(lastDayFromEndsAt(endsAt))
  return formatDate(new Date(year, month, date))
}

/** How long access lasts, in words: `Until Jan 5, 2027`, `Ended`, or `none` when it does not end. */
export function describeEnd(endsAt: string | null, none = 'No end date'): string {
  if (!endsAt) return none
  return hasEnded(endsAt) ? 'Ended' : `Until ${formatLastDay(endsAt)}`
}
