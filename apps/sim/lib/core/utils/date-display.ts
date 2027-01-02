/**
 * Date and time labels for UI: days, times and ranges, in the viewer's zone or a given IANA zone.
 */

import { formatDay } from '@sim/utils/formatting'
import { LRUCache } from 'lru-cache'

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/**
 * Formats an ISO-ish date string as `MMM D`, appending `HH:mm` when the input
 * carries a time component. Parsed by string split rather than `Date` so the
 * label reflects the timestamp exactly as stored, with no timezone shifting.
 */
export function formatDateShort(dateStr: string): string {
  const hasTime = dateStr.includes('T')
  const [datePart, timePart] = dateStr.split('T')
  const [, month, day] = datePart.split('-').map(Number)
  const dateLabel = `${MONTHS[month - 1]} ${day}`
  if (hasTime && timePart) {
    return `${dateLabel} ${timePart.slice(0, 5)}`
  }
  return dateLabel
}

const ZONED_PATTERNS = {
  time: { hour: 'numeric', minute: '2-digit' },
  hour: { hour: 'numeric' },
  hour24: { hour: 'numeric', hourCycle: 'h23' },
  day: { month: 'short', day: 'numeric' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>

const zonedFormats = new LRUCache<string, Intl.DateTimeFormat>({ max: 500 })

/**
 * The formatter for `pattern` in an IANA `timeZone`, built once per zone: building one is slow,
 * and a calendar formats every hour mark on each render.
 */
function zonedFormat(pattern: keyof typeof ZONED_PATTERNS, timeZone: string): Intl.DateTimeFormat {
  const key = `${pattern}:${timeZone}`
  const cached = zonedFormats.get(key)
  if (cached !== undefined) return cached
  const format = new Intl.DateTimeFormat('en-US', { timeZone, ...ZONED_PATTERNS[pattern] })
  zonedFormats.set(key, format)
  return format
}

const timeFormat = new Intl.DateTimeFormat('en-US', ZONED_PATTERNS.time)

/** `6:00 PM`, in the viewer's zone or the given IANA `timeZone` (a calendar's own). */
export function formatTime(value: Date | string | number, timeZone?: string): string {
  const format = timeZone ? zonedFormat('time', timeZone) : timeFormat
  return format.format(new Date(value))
}

const preciseTimeFormat = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})

/** `10:10:04 AM`: a run's start or end, where seconds tell short steps apart. */
export function formatPreciseTime(value: Date | string | number): string {
  return preciseTimeFormat.format(new Date(value))
}

const hourFormat = new Intl.DateTimeFormat('en-US', ZONED_PATTERNS.hour)

/** `6 AM`: an hour mark on a schedule rail, in the viewer's zone or the given `timeZone`. */
export function formatHour(value: Date | string | number, timeZone?: string): string {
  const format = timeZone ? zonedFormat('hour', timeZone) : hourFormat
  return format.format(new Date(value))
}

/** An IANA zone name's shape: `UTC`, `America/Los_Angeles`, `Etc/GMT+5`, with a length cap. */
const IANA_TIME_ZONE_PATTERN = /^[A-Za-z][\w+-]{0,31}(?:\/[\w+-]{1,32}){0,2}$/

/**
 * The current 0–23 hour in the IANA `timeZone`, or null for a zone `Intl` does not know. The name
 * may come from a cookie, so anything not shaped like one is refused before it reaches `Intl` and
 * the format cache.
 */
export function hourInTimeZone(timeZone: string): number | null {
  if (!IANA_TIME_ZONE_PATTERN.test(timeZone)) return null
  try {
    return Number(zonedFormat('hour24', timeZone).format(new Date()))
  } catch {
    return null
  }
}

/** `10:00 AM – 10:30 AM`: a span within one day, in the viewer's zone or the given `timeZone`. */
export function formatTimeRange(startIso: string, endIso: string, timeZone?: string): string {
  return `${formatTime(startIso, timeZone)} – ${formatTime(endIso, timeZone)}`
}

const weekdayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
})

const weekdayWithYearFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

/**
 * `Mon, Dec 8` for a `YYYY-MM-DD` calendar date, with the year only when it is not this year
 * (`Mon, Dec 8, 2025`). The date names a day, not an instant, so it is read at noon UTC and
 * shown in UTC: no zone can shift it.
 */
export function formatWeekday(date: string): string {
  const format =
    Number(date.slice(0, 4)) === new Date().getFullYear() ? weekdayFormat : weekdayWithYearFormat
  return format.format(new Date(`${date}T12:00:00Z`))
}

/** `Dec` for a `YYYY-MM-DD` calendar date, read from the string so no zone can shift it. */
export function formatMonth(date: string): string {
  return MONTHS[Number(date.slice(5, 7)) - 1]
}

/**
 * `Dec 31 6:00 PM`: {@link formatDay} and the time, for rows that need the minute (runs). With a
 * `timeZone` (a schedule's own), both read in that zone and the year is left out.
 */
export function formatDayTime(iso: Date | string | number, timeZone?: string): string {
  const day = timeZone ? zonedFormat('day', timeZone).format(new Date(iso)) : formatDay(iso)
  return `${day} ${formatTime(iso, timeZone)}`
}

/** `Dec 8 10:00 AM – 10:30 AM`, or both days when the span crosses midnight. */
export function formatDayTimeRange(startIso: string, endIso: string): string {
  const sameDay = new Date(startIso).toDateString() === new Date(endIso).toDateString()
  return `${formatDayTime(startIso)} – ${sameDay ? formatTime(endIso) : formatDayTime(endIso)}`
}

/** `today at 6:00 AM`, or the day and time. */
export function formatMoment(iso: string): string {
  const date = new Date(iso)
  const day = date.toDateString() === new Date().toDateString() ? 'today' : formatDay(iso)
  return `${day} at ${formatTime(iso)}`
}
