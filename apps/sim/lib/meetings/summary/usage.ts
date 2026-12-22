import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { toBillingContext } from '@/lib/billing/core/attribution'
import { recordUsage } from '@/lib/billing/core/usage-log'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { checkMeetingUsage, type MeetingBilling } from '@/lib/meetings/billing'
import { SummaryError } from '@/lib/meetings/summary/errors'
import type { SummarySource } from '@/lib/meetings/summary/store'
import type { ProviderResponse } from '@/providers/types'

const logger = createLogger('MeetingSummaryUsage')

/** Finds who pays for a summary, and refuses one that they have no usage left for. */
export async function openSummaryBilling({
  ownerUserId,
  organizationId,
}: Pick<SummarySource, 'ownerUserId' | 'organizationId'>): Promise<MeetingBilling> {
  const usage = await checkMeetingUsage({ userId: ownerUserId, organizationId })
  if (usage.status === 'ok') return usage
  throw new SummaryError(
    usage.status === 'exceeded' ? 'usage_limit' : 'usage_unavailable',
    usage.message
  )
}

/**
 * Meters one model call, named by what it was for: the same call made again, because the run was
 * retried or replayed, is charged once. A call on the organization's own key is recorded but never
 * charged. A failure here never costs the owner their summary.
 */
export async function recordSummaryUsage(
  { attribution, included }: MeetingBilling,
  { request, transcript }: Pick<SummarySource, 'request' | 'transcript'>,
  call: string,
  { model, cost, tokens }: ProviderResponse,
  isBYOK: boolean
): Promise<void> {
  const { meetingId, capture, endedAt } = request
  const charge = included || isBYOK ? 0 : (cost?.total ?? 0)
  const reference = [
    'meeting-summary',
    meetingId,
    capture,
    Date.parse(endedAt),
    transcript.lineCount,
    call,
  ].join(':')
  try {
    await recordUsage({
      userId: attribution.actorUserId,
      ...toBillingContext(attribution),
      entries: [
        {
          category: !isBYOK && (included || charge > 0) ? 'model' : 'model_unbilled',
          includedInPlan: included,
          source: 'meeting',
          description: model,
          cost: charge,
          eventKey: reference,
          sourceReference: reference,
          metadata: { inputTokens: tokens?.input ?? 0, outputTokens: tokens?.output ?? 0 },
        },
      ],
    })
    if (charge > 0) await checkAndBillPayerOverageThreshold(attribution.billingEntity)
  } catch (error) {
    logger.error('Failed to record meeting summary usage', toError(error), { meetingId })
  }
}
