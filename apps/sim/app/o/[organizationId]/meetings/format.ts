import { formatDuration } from '@sim/utils/formatting'

const MINUTE_MS = 60_000

/** "32m" or "1h 5m": {@link formatDuration} at a meeting's minute grain; null while it's still going. */
export function formatMeetingLength(startedAt: string, endedAt: string | null): string | null {
  if (!endedAt) return null
  const minutes = Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / MINUTE_MS))
  return formatDuration(minutes * MINUTE_MS)
}
