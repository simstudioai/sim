import { db } from '@sim/db'
import { meeting, outboxEvent } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { MEETING_SUMMARY_EVENT, type SummaryRequest } from '@/lib/meetings/summary/event'
import { awaitingSummary } from '@/lib/meetings/summary/store'

/** How long late lines are given to finish arriving before they are summarized. */
const LATE_LINES_SETTLE_MS = 30_000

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

/**
 * Asks for a summary in the transaction that leaves the meeting `processing`. A meeting has one
 * request at a time: asking again replaces it, and what was begun for an older one can no longer
 * finish or fail the meeting.
 */
export async function requestSummary(
  tx: DbTransaction,
  { id: meetingId, capture, endedAt }: EndedMeeting,
  delayMs = 0
): Promise<void> {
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
  const request: SummaryRequest = { id, meetingId, capture, endedAt: endedAt.toISOString() }
  await enqueueOutboxEvent(tx, MEETING_SUMMARY_EVENT, request, {
    id,
    availableAt: new Date(Date.now() + delayMs),
    maxAttempts: MAX_STARTS,
  })
}

/** Puts the matching meeting back to `processing` and asks for its summary. */
async function summarizeAgainTx(
  tx: DbTransaction,
  where: SQL | undefined,
  delayMs?: number
): Promise<boolean> {
  const [requested] = await tx
    .update(meeting)
    .set({ status: 'processing', statusReason: null, updatedAt: new Date() })
    .where(and(where, isNull(meeting.deletedAt)))
    .returning({ id: meeting.id, capture: meeting.capture, endedAt: meeting.endedAt })
  if (!requested) return false
  await requestSummary(tx, requested, delayMs)
  return true
}

/** {@link summarizeAgainTx} on its own. */
export function summarizeAgain(where: SQL | undefined, delayMs?: number): Promise<boolean> {
  return db.transaction((tx) => summarizeAgainTx(tx, where, delayMs))
}

/**
 * Summarizes a meeting again for lines that came after its summary was written, in the transaction
 * that stores them: sent again, they would no longer be new.
 */
export async function summarizeLateLines(tx: DbTransaction, meetingId: string): Promise<void> {
  await summarizeAgainTx(
    tx,
    and(eq(meeting.id, meetingId), inArray(meeting.status, ['ready', 'failed'])),
    LATE_LINES_SETTLE_MS
  )
}

/** Summarizes a meeting again for lines that came while its summary was being written. */
export async function summarizeGrownTranscript(request: SummaryRequest): Promise<void> {
  await summarizeAgain(awaitingSummary(request), LATE_LINES_SETTLE_MS)
}
