import type { DataRetentionSettings } from '@sim/db/schema'
import { z } from 'zod'

const HOUR_MS = 3_600_000
/** How long a deleted meeting can be restored where the organization never chose a time. */
const DEFAULT_DELETED_HOURS = 30 * 24

const hoursSchema = z.number().positive().nullish()

/*
 * An organization's settings apply whatever its plan is now. How long it keeps what was said in its
 * meetings is a promise it made to people, and a lapsed Enterprise plan does not release it.
 */

/** Transcripts of meetings that started before this have expired; null keeps them all. */
export function transcriptCutoff(
  settings: DataRetentionSettings | null,
  now = new Date()
): Date | null {
  const hours = hoursSchema.parse(settings?.meetingTranscriptRetentionHours)
  return hours ? new Date(now.getTime() - hours * HOUR_MS) : null
}

/**
 * Meetings deleted before this can no longer be restored, and are purged; null keeps them all.
 * A stored null is the settings page's Forever, so only a setting never made takes the default.
 */
export function purgeCutoff(settings: DataRetentionSettings | null, now = new Date()): Date | null {
  const hours = hoursSchema.parse(settings?.softDeleteRetentionHours)
  if (hours === null) return null
  return new Date(now.getTime() - (hours ?? DEFAULT_DELETED_HOURS) * HOUR_MS)
}
