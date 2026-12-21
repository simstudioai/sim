import { AuditAction, AuditResourceType } from '@sim/audit'
import { creditsToDollars } from '@/lib/billing/credits/conversion'
import { setOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import {
  loadPolicyReview,
  preparePolicyReview,
} from '@/ee/access-requests/lib/application/kinds/policy-review'
import {
  decisionFromPreview,
  lockApproverAndRequester,
  readRaisedCreditLimit,
} from '@/ee/access-requests/lib/application/kinds/shared'
import type { AccessRequestKindResolver } from '@/ee/access-requests/lib/application/kinds/types'
import { actingUserId } from '@/ee/access-requests/lib/application/principal'

/**
 * A member's request for a higher credit cap in their organization: approval gives them their
 * own cap at `newLimitCredits`, which must be above the cap they have now.
 */
export const memberUsageLimitKind: AccessRequestKindResolver = {
  label: 'member credit limit',
  applyFields: ['newLimitCredits'],
  prepare: preparePolicyReview,
  lock: lockApproverAndRequester,
  async review(args) {
    const { preview } = await loadPolicyReview(args)
    return {
      preview,
      async apply({ executor, row, decision, source }) {
        const newLimitCredits = readRaisedCreditLimit(
          decision.newLimitCredits,
          preview.currentLimitCredits ?? 0,
          'Enter a whole-number credit limit greater than the current limit'
        )
        await setOrgMemberUsageLimit(
          row.organizationId,
          row.requesterId,
          creditsToDollars(newLimitCredits),
          actingUserId(source.actor) ?? undefined,
          executor
        )
        return { decision: decisionFromPreview(preview, { newLimitCredits }) }
      },
    }
  },
  presentFulfilled: (decision, common) => ({
    ...common,
    resolutionKind: 'usage_limit',
    group: null,
    currentLimitCredits: decision.currentLimitCredits,
  }),
  projectAudit: (decision, request) => [
    {
      action: AuditAction.ORG_MEMBER_USAGE_LIMIT_CHANGED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: request.organizationId,
      metadata: {
        requestId: request.id,
        userId: request.requester.id,
        creditLimit: decision.newLimitCredits,
        previousCreditLimit: decision.currentLimitCredits,
      },
    },
  ],
}
