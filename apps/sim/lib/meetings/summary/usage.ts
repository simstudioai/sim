import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import {
  type BillingAttributionSnapshot,
  checkAttributedUsageLimits,
  resolveOrganizationBillingAttribution,
  toBillingContext,
} from '@/lib/billing/core/attribution'
import { recordUsage, type UsageLogSource } from '@/lib/billing/core/usage-log'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { SummaryError } from '@/lib/meetings/summary/errors'
import type { SummarySource } from '@/lib/meetings/summary/store'
import type { ProviderResponse } from '@/providers/types'

const logger = createLogger('MeetingSummaryUsage')

/** Counted with the rest of Sim's own model use until meetings have a source of their own. */
const USAGE_SOURCE: UsageLogSource = 'copilot'

/** Who pays for a summary. */
export interface SummaryBilling {
  attribution: BillingAttributionSnapshot
  /** Meetings come with the organization's plan, so they are metered but never charged. */
  included: boolean
}

/** Finds who pays for a summary, and refuses one that they have no usage left for. */
export async function openSummaryBilling(
  { ownerUserId, organizationId }: Pick<SummarySource, 'ownerUserId' | 'organizationId'>,
  included: boolean
): Promise<SummaryBilling> {
  const attribution = await resolveOrganizationBillingAttribution({
    actorUserId: ownerUserId,
    organizationId,
  })
  if (!included && (await checkAttributedUsageLimits(attribution)).isExceeded)
    throw new SummaryError('usage_limit', 'The organization has reached its usage limit')
  return { attribution, included }
}

/** Meters one model call. A failure here never costs the owner their summary. */
export async function recordSummaryUsage(
  { attribution, included }: SummaryBilling,
  meetingId: string,
  { model, cost, tokens }: ProviderResponse
): Promise<void> {
  const charge = included ? 0 : (cost?.total ?? 0)
  try {
    await recordUsage({
      userId: attribution.actorUserId,
      ...toBillingContext(attribution),
      entries: [
        {
          category: charge > 0 ? 'model' : 'model_unbilled',
          source: USAGE_SOURCE,
          description: model,
          cost: charge,
          sourceReference: `meeting:${meetingId}:${generateId()}`,
          metadata: { inputTokens: tokens?.input ?? 0, outputTokens: tokens?.output ?? 0 },
        },
      ],
    })
    if (charge > 0) await checkAndBillPayerOverageThreshold(attribution.billingEntity)
  } catch (error) {
    logger.error('Failed to record meeting summary usage', toError(error), { meetingId })
  }
}
