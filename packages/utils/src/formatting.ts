/**
 * Get a user-friendly timezone abbreviation
 * @param timezone - IANA timezone string
 * @param date - Date to check for DST
 * @returns A simplified timezone string (e.g., "PST" instead of "America/Los_Angeles")
 */
export function getTimezoneAbbreviation(timezone: string, date: Date = new Date()): string {
  if (timezone === 'UTC') return 'UTC'

  const timezoneMap: Record<string, { standard: string; daylight: string }> = {
    'America/Los_Angeles': { standard: 'PST', daylight: 'PDT' },
    'America/Denver': { standard: 'MST', daylight: 'MDT' },
    'America/Chicago': { standard: 'CST', daylight: 'CDT' },
    'America/New_York': { standard: 'EST', daylight: 'EDT' },
    'Europe/London': { standard: 'GMT', daylight: 'BST' },
    'Europe/Paris': { standard: 'CET', daylight: 'CEST' },
    'Asia/Tokyo': { standard: 'JST', daylight: 'JST' }, // Japan doesn't use DST
    'Australia/Sydney': { standard: 'AEST', daylight: 'AEDT' },
    'Asia/Singapore': { standard: 'SGT', daylight: 'SGT' }, // Singapore doesn't use DST
  }

  if (timezone in timezoneMap) {
    const offset = (at: Date) =>
      new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
        .formatToParts(at)
        .find((part) => part.type === 'timeZoneName')?.value ?? ''
    const minutes = (at: Date) => {
      const match = /([+-])(\d{2}):?(\d{2})?/.exec(offset(at))
      if (!match) return 0
      const sign = match[1] === '-' ? -1 : 1
      return sign * (Number(match[2]) * 60 + Number(match[3] ?? 0))
    }
    const january = minutes(new Date(Date.UTC(date.getUTCFullYear(), 0, 1)))
    const july = minutes(new Date(Date.UTC(date.getUTCFullYear(), 6, 1)))
    // Daylight time is the larger of the year's two offsets, in either hemisphere.
    const isDST = january !== july && minutes(date) === Math.max(january, july)
    return isDST ? timezoneMap[timezone].daylight : timezoneMap[timezone].standard
  }

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'short',
    }).formatToParts(date)
    return parts.find((p) => p.type === 'timeZoneName')?.value || timezone
  } catch {
    return timezone
  }
}

/**
 * Format a date into a human-readable format
 * @param date - The date to format
 * @param timezone - Optional IANA timezone string (e.g., 'America/Los_Angeles', 'UTC')
 * @returns A formatted date string in the format "MMM D, YYYY h:mm A"
 */
export function formatDateTime(date: Date, timezone?: string): string {
  const formattedDate = date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: timezone || undefined,
  })

  if (timezone) {
    const tzAbbr = getTimezoneAbbreviation(timezone, date)
    return `${formattedDate} ${tzAbbr}`
  }

  return formattedDate
}

/**
 * `Dec 8, 2026`, in the viewer's zone or the given IANA `timeZone` (pin one where the day must
 * not shift with the machine that renders it, such as a server-sent email).
 */
export function formatDate(date: Date, timeZone?: string): string {
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone,
  })
}

/**
 * The one duration form, in its two largest units: `42s`, `2m 42s`, `1h 5m`, a zero second unit
 * dropped (`2m`, `1h`); `500ms` below a second
 * @param duration - Duration in milliseconds (number) or as string (e.g., "500ms")
 * @param options - Optional formatting options
 * @param options.precision - Number of decimal places for seconds (default: 0), trailing zeros are stripped
 * @returns A formatted duration string, or null if input is null/undefined
 */
export function formatDuration(duration: number | string, options?: { precision?: number }): string
export function formatDuration(
  duration: number | string | undefined | null,
  options?: { precision?: number }
): string | null
export function formatDuration(
  duration: number | string | undefined | null,
  options?: { precision?: number }
): string | null {
  if (duration === undefined || duration === null) {
    return null
  }

  // Parse string durations (e.g., "500ms", "0.44ms", "1234")
  let ms: number
  if (typeof duration === 'string') {
    ms = Number.parseFloat(duration.replace(/[^0-9.-]/g, ''))
    if (!Number.isFinite(ms)) {
      return duration
    }
  } else {
    ms = duration
    // Handle NaN/Infinity (e.g., cancelled blocks with no end time)
    if (!Number.isFinite(ms)) {
      return '\u2014'
    }
  }

  const precision = options?.precision ?? 0

  if (ms < 1) {
    // Zero or near-zero: show "0ms" instead of "0.00ms"
    if (ms === 0 || ms < 0.005) {
      return '0ms'
    }
    // Sub-millisecond: show with 2 decimal places
    return `${ms.toFixed(2)}ms`
  }

  if (ms < 1000) {
    // Milliseconds: round to integer
    return `${Math.round(ms)}ms`
  }

  const seconds = ms / 1000
  if (seconds < 60) {
    if (precision > 0) {
      // Strip trailing zeros (e.g., "5.00s" -> "5s", "5.10s" -> "5.1s")
      return `${seconds.toFixed(precision).replace(/\.?0+$/, '')}s`
    }
    return `${Math.floor(seconds)}s`
  }

  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = Math.floor(seconds % 60)
  if (minutes < 60) {
    return remainingSeconds ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`
  }

  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  return remainingMinutes ? `${hours}h ${remainingMinutes}m` : `${hours}h`
}

/** Time elapsed as a clock reads it: "4:07", or "1:04:07" past the first hour. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const pad = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const DAY_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const DAY_WITH_YEAR_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

/** `Dec 20`, with the year only when it is not the year of `now` (`Dec 20, 2025`). */
export function formatDay(value: Date | string | number, now: Date | number = Date.now()): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const format =
    date.getFullYear() === new Date(now).getFullYear() ? DAY_FORMAT : DAY_WITH_YEAR_FORMAT
  return format.format(date)
}

/**
 * The one relative time: `just now`, `5m ago`, `3h ago`, `1d ago`, then {@link formatDay}.
 * A future instant reads `in 5m`, `in 3h`, `in 1d`, then the date. Pass `now` where the
 * label renders on the server, so server and client agree. An invalid date reads as nothing.
 */
export function formatRelativeTime(
  value: Date | string | number,
  now: Date | number = Date.now()
): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const diff = new Date(now).getTime() - date.getTime()
  const distance = Math.abs(diff)
  if (distance < MINUTE_MS) return 'just now'
  let span: string
  if (distance < HOUR_MS) span = `${Math.floor(distance / MINUTE_MS)}m`
  else if (distance < DAY_MS) span = `${Math.floor(distance / HOUR_MS)}h`
  else if (distance < 2 * DAY_MS) span = '1d'
  else return formatDay(date, now)
  return diff > 0 ? `${span} ago` : `in ${span}`
}

/**
 * When a message arrived, the way an inbox lists it: the time for today's (`2:15 PM`), the
 * weekday for the six calendar days before (`Tue`), then {@link formatDay}. An invalid date reads
 * as nothing.
 */
export function formatReceivedAt(
  value: Date | string | number,
  now: Date | number = Date.now()
): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const today = new Date(now)
  const daysAgo = Math.round(
    (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
      new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
      DAY_MS
  )
  if (daysAgo === 0) {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  }
  if (daysAgo > 0 && daysAgo < 7) {
    return date.toLocaleDateString('en-US', { weekday: 'short' })
  }
  return formatDay(date, now)
}

/** A count grouped the one way every row and label shows it: `1,234`. */
export function formatCount(count: number): string {
  return count.toLocaleString('en-US')
}

const DOLLAR_FORMAT = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** A US-dollar amount, grouped and to the cent: `$1,234.50`. */
export function formatDollars(dollars: number): string {
  return DOLLAR_FORMAT.format(dollars)
}

const PERCENT_FORMAT = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
})

/** A 0–1 rate as a percent to one decimal, or `—` when there is no rate: `12.5%`. */
export function formatPercent(rate: number | null): string {
  return rate === null ? '—' : PERCENT_FORMAT.format(rate)
}

/**
 * Formats a count as a lower-bound claim, rounded down to two significant
 * figures (272 → "270+", 5421 → "5,400+"), so a published figure stays true
 * as the underlying count grows.
 * @param count - Non-negative integer count
 * @returns The rounded count with a trailing "+"
 */
export function formatLowerBound(count: number): string {
  const step = 10 ** Math.max(0, Math.floor(Math.log10(count)) - 1)
  return `${(Math.floor(count / step) * step).toLocaleString('en-US')}+`
}
