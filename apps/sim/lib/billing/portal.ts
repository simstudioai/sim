import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import {
  getOrganizationBillingPolicy,
  getStripeCustomerBillingPolicy,
  getUserCustomerBillingPolicy,
} from '@/lib/billing/core/billing-policy'
import { isOrganizationOwnerOrAdmin } from '@/lib/billing/core/organization'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('BillingPortalAccess')

/**
 * The Stripe customer whose billing portal `userId` may open, for their own account or an
 * organization they own or administer. The portal can cancel, restore or change the plan, each of
 * which would rewrite how a sponsorship ends, so it is refused while a sponsorship governs: the
 * organization's, or the customer's own whichever context opened it, since the owner's personal
 * customer can be the one behind the organization's sponsorship (and a personal session is also
 * checked by the organizations the user owns, including a sponsorship still being issued). Throws
 * an {@link OrchestrationError} naming the refusal.
 */
export async function resolveBillingPortalCustomer({
  userId,
  context,
  organizationId,
}: {
  userId: string
  context: 'user' | 'organization'
  organizationId?: string
}): Promise<string> {
  let stripeCustomerId: string | null = null
  if (context === 'organization') {
    if (!organizationId) throw new OrchestrationError('validation', 'organizationId is required')
    if (!(await isOrganizationOwnerOrAdmin(userId, organizationId))) {
      throw new OrchestrationError('forbidden', 'Permission denied')
    }
    const { subscription, policy } = await getOrganizationBillingPolicy(db, organizationId)
    if (!policy.changes.portal) {
      throw new OrchestrationError(
        'forbidden',
        'This organization is on a sponsored plan. Manage it from the billing page.'
      )
    }
    stripeCustomerId = subscription?.stripeCustomerId ?? null
  } else {
    const [row] = await db
      .select({ customer: user.stripeCustomerId })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
    stripeCustomerId = row?.customer || null
  }

  const customerPolicy =
    context === 'organization'
      ? stripeCustomerId
        ? await getStripeCustomerBillingPolicy(db, stripeCustomerId)
        : null
      : await getUserCustomerBillingPolicy(db, userId, stripeCustomerId)
  if (customerPolicy && !customerPolicy.changes.portal) {
    throw new OrchestrationError(
      'forbidden',
      'This account has a sponsored plan. Manage it from the billing page.'
    )
  }

  if (!stripeCustomerId) {
    logger.error('Stripe customer not found for portal session', {
      context,
      organizationId,
      userId,
    })
    throw new OrchestrationError('not_found', 'Stripe customer not found')
  }
  return stripeCustomerId
}
