import { db } from '@sim/db'
import { organization, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import {
  type BillingAttributionSnapshot,
  checkAttributedUsageLimits,
  resolveOrganizationBillingAttribution,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { getCostMultiplier } from '@/lib/core/config/env-flags'
import type { OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import type { MeetingActor } from '@/lib/meetings/access'
import { areMeetingsIncluded, type MeetingUsage, meetingUsageSchema } from '@/lib/meetings/usage'
import { MEETING_USAGE_EVENT } from '@/lib/meetings/usage-event'
import { realtimeSpeechCostPerHour } from '@/lib/speech/realtime/catalog'

const logger = createLogger('MeetingUsage')

const HOUR_MS = 3_600_000
/** Both are open for as long as a meeting records. */
const TRACKS = 2

/** Who pays for a meeting. */
export interface MeetingBilling {
  attribution: BillingAttributionSnapshot
  /** Meetings come with the organization's plan, so they are metered but never charged or limited. */
  included: boolean
}

type MeetingUsageCheck =
  | ({ status: 'ok' } & MeetingBilling)
  /** `unavailable`: it could not be found out, which says nothing about what is left. */
  | { status: 'exceeded' | 'unavailable'; message: string }

/** Whether an organization may spend more on its meetings. */
export async function checkMeetingUsage({
  userId,
  organizationId,
}: MeetingActor): Promise<MeetingUsageCheck> {
  const included = await areMeetingsIncluded(organizationId)
  if (included === null)
    return { status: 'unavailable', message: 'Meeting billing is unavailable right now' }
  const attribution = await resolveOrganizationBillingAttribution({
    actorUserId: userId,
    organizationId,
  })
  if (included) return { status: 'ok', attribution, included }
  const usage = await checkAttributedUsageLimits(attribution)
  if (!usage.isExceeded) return { status: 'ok', attribution, included }
  return {
    status: usage.reason === 'usage_unavailable' ? 'unavailable' : 'exceeded',
    message: usage.message ?? 'Your organization is out of Sim usage',
  }
}

async function payerExists({
  ownerUserId,
  organizationId,
}: Pick<MeetingUsage, 'ownerUserId' | 'organizationId'>): Promise<boolean> {
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .innerJoin(organization, eq(organization.id, organizationId))
    .where(eq(user.id, ownerUserId))
  return row !== undefined
}

/** One charge for a meeting, recorded once by its reference. */
interface MeetingCharge {
  ownerUserId: string
  organizationId: string
  /** Whether it was free when it was queued; null when that could not be read. */
  included: boolean | null
  reference: string
  description: string
  /** What it costs, before the cost multiplier, when it is not included. */
  cost: number
  metadata: Record<string, unknown>
}

/** Records a meeting's charge against whoever pays for its organization. Free when included. */
export async function recordMeetingCharge(charge: MeetingCharge): Promise<void> {
  if (!(await payerExists(charge))) {
    logger.warn('Skipped usage of a meeting whose owner or organization is gone', {
      reference: charge.reference,
    })
    return
  }
  const included = charge.included ?? (await areMeetingsIncluded(charge.organizationId))
  if (included === null) throw new Error('Whether meetings are included could not be read')
  const attribution = await resolveOrganizationBillingAttribution({
    actorUserId: charge.ownerUserId,
    organizationId: charge.organizationId,
  })
  await recordUsage({
    userId: charge.ownerUserId,
    ...toBillingContext(attribution),
    entries: [
      {
        category: 'fixed',
        includedInPlan: included,
        source: 'meeting',
        description: charge.description,
        cost: included ? 0 : charge.cost * getCostMultiplier(),
        eventKey: charge.reference,
        sourceReference: charge.reference,
        metadata: charge.metadata,
      },
    ],
  })
  if (!included) await checkAndBillPayerOverageThreshold(attribution.billingEntity)
}

async function recordMeetingUsage(usage: MeetingUsage): Promise<void> {
  const recordedMs = usage.toMs - usage.fromMs
  await recordMeetingCharge({
    ownerUserId: usage.ownerUserId,
    organizationId: usage.organizationId,
    included: usage.included,
    reference: `meeting:${usage.meetingId}:${usage.fromMs}`,
    description: 'Meeting transcription',
    cost: (recordedMs / HOUR_MS) * realtimeSpeechCostPerHour(usage.sttModel) * TRACKS,
    metadata: { meetingId: usage.meetingId, seconds: Math.round(recordedMs / 1_000) },
  })
}

export const meetingUsageOutboxHandlers = {
  [MEETING_USAGE_EVENT]: async (payload) => recordMeetingUsage(meetingUsageSchema.parse(payload)),
} satisfies OutboxHandlerRegistry
