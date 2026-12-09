import { defineAuthorizedOrganizationBillingUseCase } from '@/lib/billing/application/organization-billing/authorized-organization-billing-use-case'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import {
  confirmSponsorshipContinuation,
  describeSponsorship,
  type SponsorshipSummary,
  startSponsorshipContinuationSetup,
  withdrawSponsorshipContinuation,
} from '@/lib/billing/sponsorships/continuation'
import { SponsorshipLifecycleError } from '@/lib/billing/sponsorships/lifecycle'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getBaseUrl } from '@/lib/core/utils/urls'

export interface OrganizationSponsorshipView {
  sponsorship: (SponsorshipSummary & { canManage: boolean }) | null
}

function toOrchestrationError(error: unknown): unknown {
  if (!(error instanceof SponsorshipLifecycleError)) return error
  switch (error.code) {
    case 'not_found':
      return new OrchestrationError('not_found', error.message)
    case 'forbidden':
      return new OrchestrationError('forbidden', error.message)
    case 'invalid':
      return new OrchestrationError('validation', error.message)
    case 'conflict':
      return new OrchestrationError('conflict', error.message)
  }
}

async function withOrchestrationErrors<R>(run: () => Promise<R>): Promise<R> {
  try {
    return await run()
  } catch (error) {
    throw toOrchestrationError(error)
  }
}

function requireOwner(role: 'admin' | 'owner'): void {
  if (role !== 'owner') {
    throw new OrchestrationError(
      'forbidden',
      'Only the organization owner can choose how the sponsorship ends'
    )
  }
}

function view(summary: SponsorshipSummary | null, role: 'admin' | 'owner') {
  return {
    sponsorship: summary
      ? { ...summary, canManage: role === 'owner' && summary.kind === 'team' }
      : null,
  }
}

/** The organization's sponsorship, its end date, how it continues, and what continuing costs. */
export const getOrganizationSponsorship = defineAuthorizedOrganizationBillingUseCase({
  operation: organizationBillingOperations.sponsorshipRead,
  organizationId: (input: { organizationId: string }) => input.organizationId,
  async execute({ context }): Promise<OrganizationSponsorshipView> {
    return view(await describeSponsorship(context.organizationId), context.userRole)
  },
})

/** Opens Stripe's hosted page that saves the card a Team sponsorship continues on. */
export const startSponsorshipContinuation = defineAuthorizedOrganizationBillingUseCase({
  operation: organizationBillingOperations.sponsorshipManage,
  organizationId: (input: { organizationId: string; returnUrl: string }) => input.organizationId,
  async execute({ input, context }): Promise<{ url: string }> {
    requireOwner(context.userRole)
    if (new URL(input.returnUrl).origin !== new URL(getBaseUrl()).origin) {
      throw new OrchestrationError('validation', 'Return URL must be on this site')
    }
    return withOrchestrationErrors(() =>
      startSponsorshipContinuationSetup({
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        returnUrl: input.returnUrl,
      })
    )
  },
})

/** Continues a Team sponsorship on paid from its end date, on the card just saved. */
export const continueSponsorship = defineAuthorizedOrganizationBillingUseCase({
  operation: organizationBillingOperations.sponsorshipManage,
  organizationId: (input: { organizationId: string; setupSessionId: string }) =>
    input.organizationId,
  async execute({ input, context }): Promise<OrganizationSponsorshipView> {
    requireOwner(context.userRole)
    const summary = await withOrchestrationErrors(() =>
      confirmSponsorshipContinuation({
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        setupSessionId: input.setupSessionId,
      })
    )
    return view(summary, context.userRole)
  },
})

/** Withdraws the owner's choice to continue, so the sponsorship ends on its end date. */
export const withdrawSponsorshipContinuationUseCase = defineAuthorizedOrganizationBillingUseCase({
  operation: organizationBillingOperations.sponsorshipManage,
  organizationId: (input: { organizationId: string }) => input.organizationId,
  async execute({ context }): Promise<OrganizationSponsorshipView> {
    requireOwner(context.userRole)
    const summary = await withOrchestrationErrors(() =>
      withdrawSponsorshipContinuation({
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
      })
    )
    return view(summary, context.userRole)
  },
})
