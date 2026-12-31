const MINUTE_MS = 60_000

/** "Dec 8", with the year when it isn't this one. */
export function formatMeetingDate(startedAt: string): string {
  const date = new Date(startedAt)
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })
}

/** "32 min" or "1 hr 5 min"; null while the meeting is still going. */
export function formatMeetingLength(startedAt: string, endedAt: string | null): string | null {
  if (!endedAt) return null
  const total = Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / MINUTE_MS))
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return [hours > 0 && `${hours} hr`, minutes > 0 && `${minutes} min`].filter(Boolean).join(' ')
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
