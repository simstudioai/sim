import { z } from 'zod'
import { isFeatureKnownEnabled } from '@/lib/core/config/feature-flags'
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
  /** The model that transcribed the stretch; absent from usage queued before it was recorded. */
  sttModel: z.string().optional(),
  /** Whether it was free when it was recorded; null when that could not be read. */
  included: z.boolean().nullable(),
})
export type MeetingUsage = z.output<typeof meetingUsageSchema>

/**
 * Whether meeting notes cost the organization nothing, or null when that cannot be read, so that
 * nobody is charged on a guess.
 */
export function areMeetingsIncluded(organizationId: string): Promise<boolean | null> {
  return isFeatureKnownEnabled('meetings-included', { orgId: organizationId })
}

/** Bills recorded time, once the transaction commits. */
export async function queueMeetingUsage(
  tx: DbTransaction,
  stretch: Omit<MeetingUsage, 'included'>
): Promise<void> {
  const included = await areMeetingsIncluded(stretch.organizationId)
  const usage: MeetingUsage = { ...stretch, included }
  await enqueueOutboxEvent(tx, MEETING_USAGE_EVENT, usage)
}
