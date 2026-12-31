import { meetingDocState } from '@sim/db/schema'
import { MEETING_DOC_PARTS, type MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { meetingDocHistory, rotateCollabDocInTx } from '@/lib/collab-doc/state'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import {
  MEETING_DOC_RECONCILE_EVENT,
  MEETING_DOC_RETIRE_EVENT,
} from '@/lib/meetings/documents/events'
import { readMeetingDoc } from '@/lib/meetings/documents/store'

/**
 * Brings the live editor up to what was just written to a document, once the transaction that wrote
 * it commits. Every writer but the editor itself calls it. A document nobody ever opened there has
 * no history, and nothing to bring up to date; the meeting's lock, which the caller holds, keeps
 * one from being started meanwhile. Returns the outbox event, if there is one.
 */
export async function reconcileMeetingDoc(
  tx: DbTransaction,
  meetingId: string,
  part: MeetingDocPart
): Promise<string | null> {
  const [history] = await tx
    .select({ part: meetingDocState.part })
    .from(meetingDocState)
    .where(meetingDocHistory(meetingId, part).row)
  if (!history) return null
  const doc = await readMeetingDoc(tx, meetingId, part)
  if (!doc) return null
  return enqueueOutboxEvent(tx, MEETING_DOC_RECONCILE_EVENT, {
    meetingId,
    part,
    version: doc.version,
  })
}

/**
 * Closes a deleted meeting's documents wherever they are open, and starts new histories, so nothing
 * held open meanwhile can write to the meeting if it is restored. The caller holds its lock.
 */
export async function retireMeetingDocs(tx: DbTransaction, meetingId: string): Promise<string[]> {
  const eventIds: string[] = []
  for (const part of MEETING_DOC_PARTS) {
    const rotated = await rotateCollabDocInTx(tx, meetingDocHistory(meetingId, part))
    if (rotated)
      eventIds.push(
        await enqueueOutboxEvent(tx, MEETING_DOC_RETIRE_EVENT, { meetingId, part, ...rotated })
      )
  }
  return eventIds
}
