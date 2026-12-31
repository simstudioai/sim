import { defineAuthorizedOrganizationBillingUseCase } from '@/lib/billing/application/organization-billing/authorized-organization-billing-use-case'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import {
  createBillingPortalSession,
  resolveAccountPortalCustomer,
  resolveOrganizationPortalCustomer,
} from '@/lib/billing/portal'
import { assertOperationCapability, type OperationUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { UserAccountOperation } from '@/lib/users/application/operations'
import { authorizeAccountPreferences } from '@/lib/users/application/preferences-authorization'

interface OpenBillingPortalInput {
  context: 'user' | 'organization'
  organizationId?: string
  returnUrl?: string
}

/** Session-only: the portal can change the plan and the saved card, so no delegation may open it. */
function defineBillingPortalOperation<const Id extends string>(id: Id) {
  const operation = {
    id,
    capability: 'none',
    principalKinds: Object.freeze(['session'] as const),
  } satisfies UserAccountOperation
  assertOperationCapability(operation)
  return Object.freeze(operation)
}

export const billingPortalOperations = {
  // permission-group-exempt: managing your own plan and payment details is an account act, not a workspace act.
  // audit-exempt: opening the portal changes nothing in Sim; what the payer changes there happens at Stripe.
  open: defineBillingPortalOperation('billing.portal.open'),
} as const

const openOrganizationBillingPortal = defineAuthorizedOrganizationBillingUseCase({
  operation: organizationBillingOperations.openPortal,
  organizationId: (input: { organizationId: string; returnUrl?: string }) => input.organizationId,
  async execute({ input, context }): Promise<{ url: string }> {
    return createBillingPortalSession(
      await resolveOrganizationPortalCustomer(context.organizationId),
      input.returnUrl
    )
  },
})

/**
 * Opens Stripe's billing portal for the caller's own account, or for an organization, which is
 * authorized under {@link organizationBillingOperations.openPortal}.
 */
export const openBillingPortal: OperationUseCase<
  typeof billingPortalOperations.open,
  OpenBillingPortalInput,
  { url: string }
> = {
  operation: billingPortalOperations.open,
  async execute({ principal, input }) {
    const userId = await authorizeAccountPreferences(principal, billingPortalOperations.open)
    const { context, organizationId, returnUrl } = input
    if (context === 'organization') {
      if (!organizationId) throw new OrchestrationError('validation', 'organizationId is required')
      return openOrganizationBillingPortal.execute({
        principal,
        input: { organizationId, returnUrl },
      })
    }
    return createBillingPortalSession(await resolveAccountPortalCustomer(userId), returnUrl)
  },
}
