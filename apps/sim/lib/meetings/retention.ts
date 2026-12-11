import type { DataRetentionSettings } from '@sim/db/schema'
import { z } from 'zod'

const HOUR_MS = 3_600_000
/** How long a deleted meeting can be restored where the organization sets no time of its own. */
const DEFAULT_DELETED_HOURS = 30 * 24

const hoursSchema = z.number().positive().nullish()

/** Transcripts of meetings that started before this have expired; null keeps them all. */
export function transcriptCutoff(
  settings: DataRetentionSettings | null,
  now = new Date()
): Date | null {
  const hours = hoursSchema.parse(settings?.meetingTranscriptRetentionHours)
  return hours ? new Date(now.getTime() - hours * HOUR_MS) : null
}

/** Meetings deleted before this can no longer be restored, and are purged. */
export function purgeCutoff(settings: DataRetentionSettings | null, now = new Date()): Date {
  const hours = hoursSchema.parse(settings?.softDeleteRetentionHours) ?? DEFAULT_DELETED_HOURS
  return new Date(now.getTime() - hours * HOUR_MS)
}
