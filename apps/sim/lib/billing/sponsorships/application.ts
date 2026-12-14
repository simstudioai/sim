import type { AdminPrincipal, Principal } from '@sim/auth/principal'
import { resolveAdminActor } from '@/lib/admin/actor'
import { requireAdmin } from '@/lib/admin/operation'
import type { ContractBody } from '@/lib/api/contracts/types'
import type { adminDashboardIssueSponsorshipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  type EnterpriseProvisioningView,
  issueEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import {
  convertSponsorship,
  type EnterpriseConversionTerms,
  endSponsorship,
  extendSponsorship,
  type SponsorshipAdminActor,
} from '@/lib/billing/sponsorships/lifecycle'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'
import { assertSponsorshipIssueEnabled } from '@/lib/billing/sponsorships/stripe-terms'
import {
  issueSponsoredTeam,
  type SponsoredTeamIssueResult,
  sponsoredTeamTier,
} from '@/lib/billing/sponsorships/team-issue'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** Who the issuance is recorded as requested by: attribution, not authority. */
interface SponsorshipRequester {
  requestedByEmail: string
  requestedByUserId: string | null
  requestedByName: string
}

type IssueSponsorshipInput = ContractBody<typeof adminDashboardIssueSponsorshipContract>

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
    const admin = requireAdmin(principal, sponsorshipOperations.issue.access)
    try {
      return await issue(input, await resolveRequester(admin))
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) {
        throw new OrchestrationError('validation', error.message, { cause: error })
      }
      throw error
    }
  },
}

/** The Admin actor, in the requester fields issuance records. */
async function resolveRequester(principal: AdminPrincipal): Promise<SponsorshipRequester> {
  const actor = await resolveAdminActor(principal.credential)
  return {
    requestedByEmail: actor.email ?? 'admin-api',
    requestedByUserId: actor.id,
    requestedByName: actor.name,
  }
}

async function issue(
  terms: IssueSponsorshipInput,
  requester: SponsorshipRequester
): Promise<IssueSponsorshipResult> {
  await assertSponsorshipIssueEnabled()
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
    tier: sponsoredTeamTier(terms.plan),
    seats: terms.seats,
    endsAt: terms.endsAt,
    workspaceIds: terms.workspaceIds,
    invitations: terms.invitations,
    ...requester,
  })
  return { plan: terms.plan, issued }
}

/** An Admin change to a live sponsorship, recorded as the resolved Admin actor. */
function sponsorshipLifecycleUseCase<
  const O extends (typeof sponsorshipOperations)['extend' | 'end' | 'convert'],
  I,
  R,
>(
  operation: O,
  change: (input: I, actor: SponsorshipAdminActor) => Promise<R>
): OperationUseCase<O, I, R> {
  return {
    operation,
    async execute({ principal, input }) {
      const admin = requireAdmin(principal, operation.access)
      return change(input, await resolveAdminActor(admin.credential))
    },
  }
}

/** Moves a live sponsorship's end date. */
export const extendSponsorshipUseCase = sponsorshipLifecycleUseCase(
  sponsorshipOperations.extend,
  (input: { organizationId: string; endsAt: string }, actor) =>
    extendSponsorship({ ...input, actor })
)

/** Ends a live sponsorship now. */
export const endSponsorshipUseCase = sponsorshipLifecycleUseCase(
  sponsorshipOperations.end,
  (input: { organizationId: string }, actor) => endSponsorship({ ...input, actor })
)

/** Converts a live sponsorship to paid at its end date. */
export const convertSponsorshipUseCase = sponsorshipLifecycleUseCase(
  sponsorshipOperations.convert,
  (input: { organizationId: string; enterprise?: EnterpriseConversionTerms }, actor) =>
    convertSponsorship({ ...input, actor })
)
