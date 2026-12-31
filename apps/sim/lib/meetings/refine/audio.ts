import { db } from '@sim/db'
import { meeting, meetingAudio, outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, sql } from 'drizzle-orm'
import { type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { MEETING_REFINE_EVENT } from '@/lib/meetings/refine/event'
import type { TimelineSpan } from '@/lib/meetings/refine/lines'
import { deleteAudio, isUploadedWhole } from '@/lib/meetings/refine/storage'

const logger = createLogger('MeetingAudio')

export interface AudioReport {
  meetingId: string
  capture: number
  track: 'me' | 'others'
  outcome: 'uploaded' | 'unavailable'
  durationMs?: number
  bytes?: number
  timeline?: TimelineSpan[]
}

/** A timeline in file order, each stretch at least as late in the meeting as the one before. */
function isOrdered(timeline: readonly TimelineSpan[]): boolean {
  return timeline.every(
    (span, index) =>
      index === 0 ||
      (span.fileMs >= timeline[index - 1].fileMs && span.meetingMs >= timeline[index - 1].meetingMs)
  )
}

/**
 * Takes the recorder's word on a capture's audio. Uploaded audio counts only once storage holds
 * exactly it, with a timeline that can place it in the meeting; anything else is deleted and the
 * track goes without. Once no track is still awaited, its second transcription starts at once:
 * the ID of its event is returned to be started after this commits.
 */
export async function reportAudio(
  actor: MeetingActor,
  report: AudioReport
): Promise<{ accepted: boolean; ready: string | null }> {
  const [row] = await db
    .select({
      storageKey: meetingAudio.storageKey,
      byteSize: meetingAudio.byteSize,
      status: meetingAudio.status,
      summaryRequestId: meetingAudio.summaryRequestId,
    })
    .from(meetingAudio)
    .innerJoin(meeting, eq(meeting.id, meetingAudio.meetingId))
    .where(
      and(
        eq(meetingAudio.meetingId, report.meetingId),
        eq(meetingAudio.capture, report.capture),
        eq(meetingAudio.track, report.track),
        ownedMeetings(actor)
      )
    )
  if (!row) return { accepted: false, ready: null }
  if (row.status === 'uploaded' && report.outcome === 'uploaded') {
    return { accepted: true, ready: null }
  }

  const whole =
    report.outcome === 'uploaded' &&
    report.bytes === row.byteSize &&
    report.durationMs !== undefined &&
    report.timeline !== undefined &&
    isOrdered(report.timeline) &&
    row.byteSize !== null &&
    (await isUploadedWhole(row.storageKey, row.byteSize))

  const result = await db.transaction(async (tx) => {
    const ofCapture = and(
      eq(meetingAudio.meetingId, report.meetingId),
      eq(meetingAudio.capture, report.capture),
      eq(meetingAudio.summaryRequestId, row.summaryRequestId)
    )
    // Reports of one capture's tracks take turns, so the last one sees that it is the last.
    const tracks = await tx
      .select({ track: meetingAudio.track, status: meetingAudio.status })
      .from(meetingAudio)
      .where(ofCapture)
      .for('update')
    // Read again under the lock: an earlier report of this upload may have been taken meanwhile.
    const status = tracks.find(({ track }) => track === report.track)?.status
    if (status !== 'awaiting_upload') {
      const taken = status === 'uploaded' || status === 'transcribed'
      return { accepted: taken && report.outcome === 'uploaded', ready: null, keep: taken }
    }
    await tx
      .update(meetingAudio)
      .set(
        whole
          ? {
              status: 'uploaded',
              durationMs: report.durationMs,
              timeline: report.timeline,
              uploadedAt: new Date(),
            }
          : {
              status: report.outcome === 'uploaded' ? 'failed' : 'abandoned',
              failureReason: report.outcome === 'uploaded' ? 'upload_mismatch' : 'not_uploaded',
            }
      )
      .where(and(ofCapture, eq(meetingAudio.track, report.track)))
    const awaited = tracks.some(
      ({ track, status }) => track !== report.track && status === 'awaiting_upload'
    )
    if (awaited) return { accepted: whole, ready: null, keep: whole }
    const [due] = await tx
      .update(outboxEvent)
      .set({ availableAt: new Date() })
      .where(
        and(
          eq(outboxEvent.eventType, MEETING_REFINE_EVENT),
          eq(outboxEvent.status, 'pending'),
          sql`${outboxEvent.payload} ->> 'summaryRequestId' = ${row.summaryRequestId}`
        )
      )
      .returning({ id: outboxEvent.id })
    return { accepted: whole, ready: due?.id ?? null, keep: whole }
  })

  // Audio the meeting has taken, by this report or an earlier one, is never deleted here.
  if (!result.keep && report.outcome === 'uploaded') {
    logger.warn('Meeting audio refused', {
      meetingId: report.meetingId,
      track: report.track,
      whole,
    })
    await deleteAudio(row.storageKey).catch((error: unknown) =>
      logger.warn('Could not delete refused meeting audio; the sweep will', {
        meetingId: report.meetingId,
        error: getErrorMessage(error),
      })
    )
  }
  return { accepted: result.accepted, ready: result.ready }
}
