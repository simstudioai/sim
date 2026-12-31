import { z } from 'zod'
import { enqueueOutboxEvent, type OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { recordMeetingCharge } from '@/lib/meetings/billing'
import { MEETING_BATCH_USAGE_EVENT } from '@/lib/meetings/refine/event'
import { areMeetingsIncluded } from '@/lib/meetings/usage'
import { batchSpeechCostPerHour } from '@/lib/speech/batch/catalog'

const HOUR_MS = 3_600_000

const batchUsageSchema = z.object({
  meetingId: z.string().min(1),
  ownerUserId: z.string().min(1),
  organizationId: z.string().min(1),
  capture: z.number().int(),
  track: z.enum(['me', 'others']),
  /** How long the track's audio was. */
  audioMs: z.number().int().min(0),
  model: z.string().min(1),
  /** Whether it was free when it was queued; null when that could not be read. */
  included: z.boolean().nullable(),
})
type BatchUsage = z.output<typeof batchUsageSchema>

/** Bills one track's second transcription, once the transaction that used it commits. */
export async function queueBatchUsage(
  tx: DbTransaction,
  usage: Omit<BatchUsage, 'included'>
): Promise<void> {
  const included = await areMeetingsIncluded(usage.organizationId)
  await enqueueOutboxEvent(tx, MEETING_BATCH_USAGE_EVENT, { ...usage, included })
}

async function recordBatchUsage(usage: BatchUsage): Promise<void> {
  await recordMeetingCharge({
    ownerUserId: usage.ownerUserId,
    organizationId: usage.organizationId,
    included: usage.included,
    reference: `meeting:${usage.meetingId}:batch:${usage.capture}:${usage.track}`,
    description: 'Meeting transcript refinement',
    cost: (usage.audioMs / HOUR_MS) * batchSpeechCostPerHour(usage.model),
    metadata: {
      meetingId: usage.meetingId,
      track: usage.track,
      seconds: Math.round(usage.audioMs / 1_000),
    },
  })
}

export const meetingBatchUsageOutboxHandlers = {
  [MEETING_BATCH_USAGE_EVENT]: async (payload) => recordBatchUsage(batchUsageSchema.parse(payload)),
} satisfies OutboxHandlerRegistry
