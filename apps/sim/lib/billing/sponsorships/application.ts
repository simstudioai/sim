import type { Principal } from '@sim/auth/principal'
import type { ContractBody } from '@/lib/api/contracts/types'
import type { adminDashboardIssueSponsorshipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  type EnterpriseProvisioningView,
  issueEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'
import {
  issueSponsoredTeam,
  type SponsoredTeamIssueResult,
} from '@/lib/billing/sponsorships/team-issue'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** Who the issuance is recorded as requested by: attribution, not authority. */
interface SponsorshipRequester {
  requestedByEmail: string
  requestedByUserId: string | null
  requestedByName?: string
}

interface IssueSponsorshipInput {
  terms: ContractBody<typeof adminDashboardIssueSponsorshipContract>
  requester: SponsorshipRequester
}

type IssueSponsorshipResult =
  | { plan: 'enterprise'; provisioning: EnterpriseProvisioningView }
  | { plan: 'pro_for_teams' | 'max_for_teams'; issued: SponsoredTeamIssueResult }

/**
 * Issues a sponsored Team or a sponsored Enterprise pilot. Only a platform administrator with
 * full access may: a read-only Admin credential is refused, whatever surface it arrives through.
 */
export const issueSponsorship: OperationUseCase<
  typeof sponsorshipOperations.issue,
  IssueSponsorshipInput,
  IssueSponsorshipResult
> = {
  operation: sponsorshipOperations.issue,
  async execute({ principal, input }: { principal: Principal; input: IssueSponsorshipInput }) {
    if (principal.kind !== 'admin') {
      throw new OrchestrationError('forbidden', 'Admin credential required')
    }
    if (principal.access !== 'write') {
      throw new OrchestrationError('forbidden', 'Full Admin access required')
    }
    const { terms, requester } = input
    if (terms.plan === 'enterprise') {
      const { plan, endsAt, usageLimitDollars, ...enterprise } = terms
      const provisioning = await issueEnterpriseProvisioning({
        ...enterprise,
        usageLimitCredits:
          usageLimitDollars === undefined ? undefined : dollarsToCredits(usageLimitDollars),
        sponsorshipEndsAt: endsAt,
        ...requester,
      })
      return { plan, provisioning }
    }
    const issued = await issueSponsoredTeam({
      ownerUserId: terms.ownerUserId,
      organizationName: terms.organizationName,
      tier: terms.plan === 'max_for_teams' ? 'max' : 'pro',
      seats: terms.seats,
      endsAt: terms.endsAt,
      workspaceIds: terms.workspaceIds,
      invitations: terms.invitations,
      ...requester,
    })
    return { plan: terms.plan, issued }
  },
}
