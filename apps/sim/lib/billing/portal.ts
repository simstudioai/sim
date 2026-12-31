import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { parseOriginList } from '@sim/utils/url'
import { eq } from 'drizzle-orm'
import {
  getOrganizationBillingPolicy,
  getStripeCustomerBillingPolicy,
} from '@/lib/billing/core/billing-policy'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getTrustedOrigins } from '@/lib/core/security/trusted-origins'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'

/**
 * The Stripe customer the organization's subscription bills. The portal can cancel, restore or
 * change the plan, each of which would rewrite how a sponsorship ends, so it is refused while a
 * sponsorship governs the organization.
 */
export async function resolveOrganizationPortalCustomer(
  organizationId: string
): Promise<string | null> {
  const { subscription, policy } = await getOrganizationBillingPolicy(db, organizationId)
  if (!policy.changes.portal) {
    throw new OrchestrationError(
      'forbidden',
      'This organization is on a sponsored plan. Manage it from the billing page.'
    )
  }
  return subscription?.stripeCustomerId ?? null
}

/** The Stripe customer of the account itself. */
export async function resolveAccountPortalCustomer(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ customer: user.stripeCustomerId })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  return row?.customer || null
}

/**
 * The page Stripe sends the payer back to, as an absolute URL. Accepts an http(s) address on one of
 * the origins sign-in trusts rather than only the app's own, since the billing page sends its own
 * address and a deployment may be open on an alias domain.
 */
function parsePortalReturnUrl(returnUrl: string): string {
  const url = URL.canParse(returnUrl) ? new URL(returnUrl) : null
  if (
    !url ||
    /** A `blob:` URL reports the origin of the page that made it. */
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    !parseOriginList(getTrustedOrigins().join(',')).includes(url.origin)
  ) {
    throw new OrchestrationError('validation', 'Return URL must be on this site')
  }
  return url.href
}

/**
 * Opens Stripe's billing portal for a customer the caller is already authorized to manage.
 * Refused while a sponsorship governs any of the customer's subscriptions, whichever context
 * opened it: the owner's personal customer can be the one behind the organization's sponsorship.
 */
export async function createBillingPortalSession(
  stripeCustomerId: string | null,
  returnUrl = `${getBaseUrl()}${APP_ENTRY_PATH}?billing=updated`
): Promise<{ url: string }> {
  if (!stripeCustomerId) throw new OrchestrationError('not_found', 'Stripe customer not found')
  const { changes } = await getStripeCustomerBillingPolicy(db, stripeCustomerId)
  if (!changes.portal) {
    throw new OrchestrationError(
      'forbidden',
      'This account has a sponsored plan. Manage it from the billing page.'
    )
  }
  const portal = await requireStripeClient().billingPortal.sessions.create({
    customer: stripeCustomerId,
    return_url: parsePortalReturnUrl(returnUrl),
  })
  return { url: portal.url }
}
