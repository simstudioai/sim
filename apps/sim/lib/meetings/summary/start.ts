import { db } from '@sim/db'
import { listInflightOutboxEvents, processOutboxEventById } from '@/lib/core/outbox/service'
import { runDetached } from '@/lib/core/utils/background'
import { MEETING_SUMMARY_EVENT } from '@/lib/meetings/summary/event'
import { meetingSummaryOutboxHandlers } from '@/lib/meetings/summary/outbox'

/**
 * Starts a requested summary now that its transaction has committed, rather than on the outbox's
 * next pass. The outbox hands each request out once, so this never starts one twice, and a start
 * that fails is left to it. Kept apart from asking for one, which much of Sim reaches through
 * organization membership and which must not carry the model providers with it.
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
