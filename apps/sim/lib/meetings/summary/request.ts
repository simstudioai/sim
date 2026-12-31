import { db } from '@sim/db'
import { meeting, meetingSummary, outboxEvent } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNotNull, isNull, notExists, type SQL, sql } from 'drizzle-orm'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { MEETING_SUMMARY_EVENT, type SummaryRequest } from '@/lib/meetings/summary/event'
import { awaitingSummary } from '@/lib/meetings/summary/store'

/** How long late lines, or notes still being written, are given before they are summarized. */
const SETTLE_MS = 30_000

/**
 * How often a summary is started before it is given up on. Where Trigger.dev runs it, each start
 * has its own retries.
 */
const MAX_STARTS = 5

/** A meeting as it stood when it ended. */
interface EndedMeeting {
  id: string
  capture: number
  endedAt: Date | null
}

interface RequestOptions {
  delayMs?: number
  /** See {@link SummaryRequest}. */
  isNotesRerun?: boolean
  /** See {@link SummaryRequest}. */
  replacesVersion?: number
}

interface AgainOptions extends RequestOptions {
  /** Writes over the summary as it stands now, its owner's edits included. */
  replacesEdits?: boolean
}

/**
 * Asks for a summary in the transaction that leaves the meeting `processing`, and returns the
 * request's ID. A meeting has one request at a time: asking again replaces it, and what was begun
 * for an older one can no longer finish or fail the meeting.
 */
export async function requestSummary(
  tx: DbTransaction,
  { id: meetingId, capture, endedAt }: EndedMeeting,
  { delayMs = 0, isNotesRerun, replacesVersion }: RequestOptions = {}
): Promise<string> {
  if (!endedAt) throw new Error('Only a meeting that has ended can be summarized')
  await tx
    .delete(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, MEETING_SUMMARY_EVENT),
        eq(outboxEvent.status, 'pending'),
        sql`${outboxEvent.payload} ->> 'meetingId' = ${meetingId}`
      )
    )
  const id = generateId()
  await tx.update(meeting).set({ summaryRequestId: id }).where(eq(meeting.id, meetingId))
  const request: SummaryRequest = {
    id,
    meetingId,
    capture,
    endedAt: endedAt.toISOString(),
    ...(isNotesRerun ? { isNotesRerun } : {}),
    ...(replacesVersion === undefined ? {} : { replacesVersion }),
  }
  await enqueueOutboxEvent(tx, MEETING_SUMMARY_EVENT, request, {
    id,
    availableAt: new Date(Date.now() + delayMs),
    maxAttempts: MAX_STARTS,
  })
  return id
}

/** Puts the matching meeting back to `processing` and asks for its summary. */
async function summarizeAgainTx(
  tx: DbTransaction,
  where: SQL | undefined,
  { replacesEdits, ...options }: AgainOptions = {}
): Promise<boolean> {
  const [requested] = await tx
    .update(meeting)
    .set({ status: 'processing', statusReason: null, updatedAt: new Date() })
    .where(and(where, isNull(meeting.deletedAt)))
    .returning({ id: meeting.id, capture: meeting.capture, endedAt: meeting.endedAt })
  if (!requested) return false
  if (replacesEdits) {
    // Read under the meeting's lock, which every edit takes, so no edit falls between.
    const [current] = await tx
      .select({ version: meetingSummary.version })
      .from(meetingSummary)
      .where(eq(meetingSummary.meetingId, requested.id))
    options.replacesVersion = current?.version
  }
  await requestSummary(tx, requested, options)
  return true
}

/** Matches a meeting whose summary its owner has not edited, so writing it again loses nothing. */
export function withoutOwnerEdits(): SQL {
  return notExists(
    db
      .select({ meetingId: meetingSummary.meetingId })
      .from(meetingSummary)
      .where(
        and(eq(meetingSummary.meetingId, meeting.id), isNotNull(meetingSummary.editedByOwnerAt))
      )
  )
}

/** {@link summarizeAgainTx} on its own. */
export function summarizeAgain(where: SQL | undefined, options?: AgainOptions): Promise<boolean> {
  return db.transaction((tx) => summarizeAgainTx(tx, where, options))
}

/**
 * Summarizes a meeting again for lines that came after its summary was written, in the transaction
 * that stores them: sent again, they would no longer be new.
 */
export async function summarizeLateLines(tx: DbTransaction, meetingId: string): Promise<void> {
  await summarizeAgainTx(
    tx,
    and(eq(meeting.id, meetingId), inArray(meeting.status, ['ready', 'failed'])),
    { delayMs: SETTLE_MS }
  )
}

/**
 * Summarizes a meeting again for lines, notes, a change of calendar event or a voice's new name
 * that came while its summary was being written, once they have had time to settle. Notes are the
 * reason at most once for each ending.
 */
export async function summarizeNewMaterial(
  request: SummaryRequest,
  reason: 'transcript_changed' | 'event_changed' | 'notes_changed' | 'names_changed'
): Promise<void> {
  await summarizeAgain(awaitingSummary(request), {
    delayMs: SETTLE_MS,
    isNotesRerun: request.isNotesRerun || reason === 'notes_changed',
    replacesVersion: request.replacesVersion,
  })
}
