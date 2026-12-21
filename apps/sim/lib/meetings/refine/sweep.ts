import { db } from '@sim/db'
import { meetingAudio } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import {
  MEETING_AUDIO_MAX_AGE_MS,
  MEETING_AUDIO_ROW_RETENTION_MS,
} from '@/lib/meetings/refine/constants'
import { deleteAudio } from '@/lib/meetings/refine/storage'

const logger = createLogger('MeetingAudioSweep')

/** Far more audio than goes stale in the minute between sweeps. */
const BATCH_SIZE = 100

/**
 * Deletes from storage any meeting audio still there long after its Stop, whatever became of it:
 * a recorder that uploaded and never said so, a transcription that died, a meeting purged, or
 * an upload that finished after its audio was first deleted. No upload URL can still write by now,
 * so only here does a row record that its object is gone. One whose deletion keeps failing goes to
 * the back, so it never holds up the rest, and is tried again next time.
 * Rows long done are forgotten. No deletion starts after `budgetMs`; what is left waits for the
 * next sweep.
 */
export async function deleteStaleMeetingAudio(
  budgetMs: number
): Promise<{ deleted: number; failed: number }> {
  const now = Date.now()
  const stale = await db
    .select({
      meetingId: meetingAudio.meetingId,
      capture: meetingAudio.capture,
      track: meetingAudio.track,
      storageKey: meetingAudio.storageKey,
    })
    .from(meetingAudio)
    .where(
      and(
        isNull(meetingAudio.objectDeletedAt),
        lt(meetingAudio.createdAt, new Date(now - MEETING_AUDIO_MAX_AGE_MS))
      )
    )
    .orderBy(sql`${meetingAudio.deleteFailedAt} ASC NULLS FIRST`, asc(meetingAudio.createdAt))
    .limit(BATCH_SIZE)
  let deleted = 0
  let failed = 0
  for (const row of stale) {
    if (Date.now() - now >= budgetMs) break
    const track = and(
      eq(meetingAudio.meetingId, row.meetingId),
      eq(meetingAudio.capture, row.capture),
      eq(meetingAudio.track, row.track)
    )
    try {
      await deleteAudio(row.storageKey)
      await db.update(meetingAudio).set({ objectDeletedAt: new Date() }).where(track)
      deleted++
    } catch (error) {
      failed++
      await db.update(meetingAudio).set({ deleteFailedAt: new Date() }).where(track)
      logger.error('Could not delete stale meeting audio', {
        meetingId: row.meetingId,
        track: row.track,
        error: getErrorMessage(error),
      })
    }
  }
  const done = and(
    isNotNull(meetingAudio.objectDeletedAt),
    lt(meetingAudio.objectDeletedAt, new Date(now - MEETING_AUDIO_ROW_RETENTION_MS))
  )
  const forgotten = db
    .select({ meetingId: meetingAudio.meetingId })
    .from(meetingAudio)
    .where(done)
    .limit(BATCH_SIZE)
  await db.delete(meetingAudio).where(and(done, inArray(meetingAudio.meetingId, forgotten)))
  return { deleted, failed }
}
