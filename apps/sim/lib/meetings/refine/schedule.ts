import { meeting, meetingAudio } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { REFINE_AUDIO_WAIT_MS } from '@/lib/meetings/refine/constants'
import { MEETING_REFINE_EVENT, type RefineRequest } from '@/lib/meetings/refine/event'

/** Tries where it runs in this process; on Trigger.dev, starts, the last giving up instead. */
const MAX_ATTEMPTS = 3

/** A track of a capture's audio the recorder holds, and its size. */
export interface DeclaredAudio {
  track: 'me' | 'others'
  bytes: number
}

/** Audio the recorder is still to upload. */
export interface PendingUpload {
  track: 'me' | 'others'
  storageKey: string
  bytes: number
}

/**
 * Where a track's audio is stored. The last part names the upload, which storage keeps with the
 * object, so an object that is not this upload's is told apart.
 */
function audioStorageKey(
  organizationId: string,
  meetingId: string,
  capture: number,
  track: DeclaredAudio['track']
): string {
  return `meeting-audio/${organizationId}/${meetingId}/${capture}/${track}/${generateId()}.ogg`
}

/** The upload a stored audio object must carry to be the one its row is waiting for. */
export function uploadIdOf(storageKey: string): string {
  return storageKey.slice(storageKey.lastIndexOf('/') + 1).replace(/\.ogg$/, '')
}

/**
 * Holds a capture's summary back for its audio, in the transaction that ends the capture: a row
 * for each track the recorder holds, and the second transcription, which runs once all of them
 * are uploaded or once the recorder has had its time.
 */
export async function holdSummaryForAudio(
  tx: DbTransaction,
  ended: { id: string; organizationId: string; capture: number },
  summaryRequestId: string,
  audio: DeclaredAudio[]
): Promise<void> {
  const tracks = new Map(audio.map((each) => [each.track, each.bytes]))
  await tx.insert(meetingAudio).values(
    [...tracks].map(([track, bytes]) => ({
      meetingId: ended.id,
      capture: ended.capture,
      track,
      organizationId: ended.organizationId,
      storageKey: audioStorageKey(ended.organizationId, ended.id, ended.capture, track),
      summaryRequestId,
      byteSize: bytes,
    }))
  )
  const request: RefineRequest = { meetingId: ended.id, capture: ended.capture, summaryRequestId }
  await enqueueOutboxEvent(tx, MEETING_REFINE_EVENT, request, {
    availableAt: new Date(Date.now() + REFINE_AUDIO_WAIT_MS),
    maxAttempts: MAX_ATTEMPTS,
  })
}

/**
 * What the recorder still has to upload for the summary the meeting waits for, or null when that
 * summary waits for no audio.
 */
export async function pendingUploads(
  tx: DbTransaction,
  stopped: { id: string; capture: number }
): Promise<{ summaryRequestId: string; uploads: PendingUpload[] } | null> {
  const rows = await tx
    .select({
      summaryRequestId: meetingAudio.summaryRequestId,
      track: meetingAudio.track,
      storageKey: meetingAudio.storageKey,
      bytes: meetingAudio.byteSize,
      status: meetingAudio.status,
    })
    .from(meetingAudio)
    .innerJoin(
      meeting,
      and(
        eq(meeting.id, meetingAudio.meetingId),
        eq(meeting.summaryRequestId, meetingAudio.summaryRequestId),
        eq(meeting.status, 'processing')
      )
    )
    .where(and(eq(meetingAudio.meetingId, stopped.id), eq(meetingAudio.capture, stopped.capture)))
  if (rows.length === 0) return null
  return {
    summaryRequestId: rows[0].summaryRequestId,
    uploads: rows.flatMap(({ track, storageKey, bytes, status }) =>
      status === 'awaiting_upload' && bytes !== null ? [{ track, storageKey, bytes }] : []
    ),
  }
}
