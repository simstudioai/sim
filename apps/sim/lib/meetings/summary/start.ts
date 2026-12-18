import { db } from '@sim/db'
import { meeting, outboxEvent } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { eq } from 'drizzle-orm'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { runDetached } from '@/lib/core/utils/background'
import { meetingSummaryOutboxHandlers } from '@/lib/meetings/summary/outbox'

/** A timer can fire a little early, which would find the request not yet due. */
const DUE_MARGIN_MS = 250

/**
 * Starts a meeting's current summary request now that its transaction has committed, once it is
 * due, rather than on the outbox's next pass. The outbox hands each request out once, so this
 * never starts one twice, and a start that fails is left to it. Kept apart from asking for one,
 * which much of Sim reaches through organization membership and which must not carry the model
 * providers with it.
 */
export function startSummary(meetingId: string): void {
  runDetached('meeting-summary-start', async () => {
    const [request] = await db
      .select({ id: outboxEvent.id, availableAt: outboxEvent.availableAt })
      .from(meeting)
      .innerJoin(outboxEvent, eq(outboxEvent.id, meeting.summaryRequestId))
      .where(eq(meeting.id, meetingId))
    if (!request) return
    await sleep(request.availableAt.getTime() - Date.now() + DUE_MARGIN_MS)
    await processOutboxEventById(request.id, meetingSummaryOutboxHandlers)
  })
}
