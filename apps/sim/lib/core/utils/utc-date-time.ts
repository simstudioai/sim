/**
 * The instant an ISO 8601 date or date-time names, reading a value without an offset as UTC rather
 * than the server's local time. Null for anything else, including a calendar date that does not
 * exist (`2026-02-30`), which `Date` would otherwise roll forward into the next month.
 */
export function parseUtcDateTime(value: string): Date | null {
  const trimmed = value.trim()
  const calendarDate = /^(\d{4})-(\d{2})-(\d{2})(T|$)/.exec(trimmed)
  if (!calendarDate) return null
  const month = Number(calendarDate[2]) - 1
  const day = Number(calendarDate[3])
  const dayStart = new Date(Date.UTC(Number(calendarDate[1]), month, day))
  if (dayStart.getUTCMonth() !== month || dayStart.getUTCDate() !== day) return null
  const hasNoOffset = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)
  const date = new Date(hasNoOffset ? `${trimmed}Z` : trimmed)
  return Number.isNaN(date.getTime()) ? null : date
}
