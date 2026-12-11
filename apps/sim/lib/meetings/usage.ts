import { z } from 'zod'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'
import { MEETING_USAGE_EVENT } from '@/lib/meetings/usage-event'

export const meetingUsageSchema = z.object({
  meetingId: z.string().min(1),
  ownerUserId: z.string().min(1),
  organizationId: z.string().min(1),
  /** The stretch of the meeting's recorded time to record; stretches never overlap. */
  fromMs: z.number().int().min(0),
  toMs: z.number().int().min(0),
})
export type MeetingUsage = z.output<typeof meetingUsageSchema>

/** Bills recorded time, once the transaction that ends the capture commits. */
export async function queueMeetingUsage(tx: DbTransaction, usage: MeetingUsage): Promise<void> {
  await enqueueOutboxEvent(tx, MEETING_USAGE_EVENT, usage)
}
