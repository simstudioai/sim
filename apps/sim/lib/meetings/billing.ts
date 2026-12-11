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
import { areMeetingsIncluded } from '@/lib/meetings/feature-flag'
import { type MeetingUsage, meetingUsageSchema } from '@/lib/meetings/usage'
import { MEETING_USAGE_EVENT } from '@/lib/meetings/usage-event'

const logger = createLogger('MeetingUsage')

const HOUR_MS = 3_600_000
/** ElevenLabs' published price for an hour of one track of realtime transcription, in dollars. */
const TRACK_COST_PER_HOUR = 0.22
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

async function payerExists({ ownerUserId, organizationId }: MeetingUsage): Promise<boolean> {
  const [row] = await db
    .select({ id: user.id })
    .from(user)
    .innerJoin(organization, eq(organization.id, organizationId))
    .where(eq(user.id, ownerUserId))
  return row !== undefined
}

async function recordMeetingUsage(usage: MeetingUsage): Promise<void> {
  if (!(await payerExists(usage))) {
    logger.warn('Skipped usage of a meeting whose owner or organization is gone', usage)
    return
  }
  const included = await areMeetingsIncluded(usage.organizationId)
  if (included === null) throw new Error('Whether meetings are included could not be read')
  const attribution = await resolveOrganizationBillingAttribution({
    actorUserId: usage.ownerUserId,
    organizationId: usage.organizationId,
  })
  const recordedMs = usage.toMs - usage.fromMs
  const reference = `meeting:${usage.meetingId}:${usage.fromMs}`
  await recordUsage({
    userId: usage.ownerUserId,
    ...toBillingContext(attribution),
    entries: [
      {
        category: included ? 'model_unbilled' : 'fixed',
        source: 'meeting',
        description: 'Meeting transcription',
        cost: included
          ? 0
          : (recordedMs / HOUR_MS) * TRACK_COST_PER_HOUR * TRACKS * getCostMultiplier(),
        eventKey: reference,
        sourceReference: reference,
        metadata: { meetingId: usage.meetingId, seconds: Math.round(recordedMs / 1_000) },
      },
    ],
  })
  if (!included) await checkAndBillPayerOverageThreshold(attribution.billingEntity)
}

export const meetingUsageOutboxHandlers = {
  [MEETING_USAGE_EVENT]: async (payload) => recordMeetingUsage(meetingUsageSchema.parse(payload)),
} satisfies OutboxHandlerRegistry
