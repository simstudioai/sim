import type { DataRetentionSettings } from '@sim/db/schema'
import { z } from 'zod'
import {
  DELETED_MEETING_RETENTION_HOURS,
  DEPARTED_MEETING_RETENTION_HOURS,
} from '@/lib/meetings/constants'

const HOUR_MS = 3_600_000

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

/** Meetings deleted before this can no longer be restored, and are purged; null keeps them all. */
export function purgeCutoff(settings: DataRetentionSettings | null, now = new Date()): Date | null {
  const hours = hoursSchema.parse(settings?.deletedMeetingRetentionHours)
  if (hours === null) return null
  return new Date(now.getTime() - (hours ?? DELETED_MEETING_RETENTION_HOURS) * HOUR_MS)
}

/** Meetings whose owner left the organization before this are purged. */
export function departedCutoff(now = new Date()): Date {
  return new Date(now.getTime() - DEPARTED_MEETING_RETENTION_HOURS * HOUR_MS)
}
