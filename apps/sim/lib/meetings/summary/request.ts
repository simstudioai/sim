import { db } from '@sim/db'
import { meeting } from '@sim/db/schema'
import { and, eq, inArray, isNull, type SQL } from 'drizzle-orm'
import {
  enqueueOutboxEvent,
  listInflightOutboxEvents,
  processOutboxEventById,
} from '@/lib/core/outbox/service'
import { runDetached } from '@/lib/core/utils/background'
import type { DbTransaction } from '@/lib/db/types'
import { MEETING_SUMMARY_EVENT } from '@/lib/meetings/summary/event'
import { meetingSummaryOutboxHandlers } from '@/lib/meetings/summary/outbox'

/** How long late lines are given to finish arriving before they are summarized. */
const LATE_LINES_SETTLE_MS = 30_000

/** Asks for a summary in the transaction that leaves the meeting `processing`. */
export async function requestSummary(
  tx: DbTransaction,
  meetingId: string,
  delayMs = 0
): Promise<void> {
  await enqueueOutboxEvent(
    tx,
    MEETING_SUMMARY_EVENT,
    { meetingId },
    { availableAt: new Date(Date.now() + delayMs) }
  )
}

/**
 * Starts a requested summary now that its transaction has committed, rather than on the outbox's
 * next pass. The outbox hands each request out once, so this never starts one twice, and a start
 * that fails is left to it.
 */
export function startSummary(meetingId: string): void {
  runDetached('meeting-summary-start', async () => {
    const requests = await listInflightOutboxEvents(db, [MEETING_SUMMARY_EVENT], {
      payloadKey: 'meetingId',
      payloadValue: meetingId,
    })
    for (const { id } of requests) await processOutboxEventById(id, meetingSummaryOutboxHandlers)
  })
}

/** Puts the matching meeting back to `processing` and asks for its summary. */
export async function summarizeAgain(
  meetingId: string,
  { from, owned, delayMs }: { from: readonly ('ready' | 'failed')[]; owned?: SQL; delayMs?: number }
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const requested = await tx
      .update(meeting)
      .set({ status: 'processing', statusReason: null, updatedAt: new Date() })
      .where(
        and(
          eq(meeting.id, meetingId),
          inArray(meeting.status, from),
          isNull(meeting.deletedAt),
          owned
        )
      )
      .returning({ id: meeting.id })
    if (requested.length === 0) return false
    await requestSummary(tx, meetingId, delayMs)
    return true
  })
}

/** Summarizes a meeting again for lines that came after its summary was written. */
export async function summarizeLateLines(meetingId: string): Promise<void> {
  await summarizeAgain(meetingId, { from: ['ready', 'failed'], delayMs: LATE_LINES_SETTLE_MS })
}
