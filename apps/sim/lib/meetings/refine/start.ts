import { processOutboxEventById } from '@/lib/core/outbox/service'
import { runDetached } from '@/lib/core/utils/background'
import { meetingRefineOutboxHandlers } from '@/lib/meetings/refine/outbox'

/**
 * Starts a second transcription whose audio has all arrived, now that the transaction that said
 * so has committed, rather than on the outbox's next pass. The outbox hands each event out once,
 * so this never starts one twice.
 */
export function startRefinement(eventId: string): void {
  runDetached('meeting-refine-start', () =>
    processOutboxEventById(eventId, meetingRefineOutboxHandlers)
  )
}
