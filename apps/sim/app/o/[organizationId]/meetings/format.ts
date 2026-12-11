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

/** Time into a meeting: "4:07", or "1:04:07" past the first hour. */
export function formatOffset(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const padded = String(seconds % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${padded}`
    : `${minutes}:${padded}`
}
