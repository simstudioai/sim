import { formatDuration } from '@sim/utils/formatting'

const MINUTE_MS = 60_000

/** "32m" or "1h 5m": {@link formatDuration} at a meeting's minute grain; null while it's still going. */
export function formatMeetingLength(startedAt: string, endedAt: string | null): string | null {
  if (!endedAt) return null
  const minutes = Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / MINUTE_MS))
  return formatDuration(minutes * MINUTE_MS)
}

const EVENT_TIME = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/** "Tue, Dec 8, 10:00 – 10:30 AM". */
export function formatEventTime({
  startsAt,
  endsAt,
}: {
  startsAt: string
  endsAt: string
}): string {
  return EVENT_TIME.formatRange(new Date(startsAt), new Date(endsAt))
}
