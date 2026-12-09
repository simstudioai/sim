import { member, subscription, subscriptionSponsorship } from '@sim/db/schema'
import { and, eq, isNull, notInArray, or } from 'drizzle-orm'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import {
  type SubscriptionSponsorship,
  selectLiveSponsorship,
} from '@/lib/billing/sponsorships/records'
import { type BillingPolicy, billingPolicy } from '@/lib/billing/subscriptions/policy'
import { TERMINAL_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'

type OrganizationSubscription = NonNullable<Awaited<ReturnType<typeof getOrganizationSubscription>>>

/** An organization's governing subscription, its sponsorship, and the policy they set. */
export interface OrganizationBillingPolicy {
  /** The entitled subscription that governs the organization, or null when none does. */
  subscription: OrganizationSubscription | null
  /**
   * The governing subscription's sponsorship record, or, when no subscription is entitled yet, a
   * live sponsorship still being issued: its row stays `incomplete` until the issue activates it.
   */
  sponsorship: SubscriptionSponsorship | null
  policy: BillingPolicy
}

/**
 * The organization's {@link BillingPolicy}, the one answer every guard reads. Counts a sponsorship
 * whose issue is still in flight, so nothing can check out onto it, cancel it, or edit its terms
 * before it activates. A caller that must agree with an issue in flight takes the organization
 * mutation lock first: the issue holds it until its row commits.
 */
export async function getOrganizationBillingPolicy(
  executor: DbOrTx,
  organizationId: string
): Promise<OrganizationBillingPolicy> {
  const governing = await getOrganizationSubscription(organizationId, {
    executor,
    onError: 'throw',
  })
  const sponsorship = governing
    ? governing.sponsorship
    : ((
        await selectLiveSponsorship(executor, organizationId, {
          includeUnrecordedStatus: true,
        })
      )?.sponsorship ?? null)
  return {
    subscription: governing,
    sponsorship,
    policy: billingPolicy(governing, sponsorship),
  }
}

/** A subscription row, its sponsorship record, and the policy they set. */
export interface SubscriptionBillingPolicy {
  subscription: typeof subscription.$inferSelect
  sponsorship: SubscriptionSponsorship | null
  policy: BillingPolicy
}

/**
 * One subscription's {@link BillingPolicy}, for a surface that acts on that row whether or not it
 * governs its organization. Null when the subscription does not exist.
 */
export async function getSubscriptionBillingPolicy(
  executor: DbOrTx,
  subscriptionId: string
): Promise<SubscriptionBillingPolicy | null> {
  const [row] = await executor
    .select({ subscription, sponsorship: subscriptionSponsorship })
    .from(subscription)
    .leftJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(eq(subscription.id, subscriptionId))
    .limit(1)
  if (!row) return null
  return { ...row, policy: billingPolicy(row.subscription, row.sponsorship) }
}

/**
 * Why a period-end cancel is refused: a sponsorship ends on the date an admin set, and a period-end
 * cancel would replace that date with the period's.
 */
export const PERIOD_END_CANCEL_REFUSAL =
  'This subscription is sponsored. Move its end date with the sponsorship extend action, or end it now.'

/**
 * The subscription an admin cancel acts on. Refuses, with an {@link OrchestrationError}, an unknown
 * subscription (`not_found`), one already canceled or with no Stripe subscription, and a
 * period-end cancel its policy refuses ({@link PERIOD_END_CANCEL_REFUSAL}) (`validation`).
 */
export async function getAdminCancellableSubscription(
  executor: DbOrTx,
  subscriptionId: string,
  atPeriodEnd: boolean
): Promise<typeof subscription.$inferSelect & { stripeSubscriptionId: string }> {
  const found = await getSubscriptionBillingPolicy(executor, subscriptionId)
  if (!found) throw new OrchestrationError('not_found', 'Subscription not found')
  const { subscription: existing, policy } = found
  if (existing.status === 'canceled') {
    throw new OrchestrationError('validation', 'Subscription is already canceled')
  }
  const { stripeSubscriptionId } = existing
  if (!stripeSubscriptionId) {
    throw new OrchestrationError('validation', 'Subscription has no Stripe subscription ID')
  }
  if (atPeriodEnd && !policy.changes.cancelAtPeriodEnd) {
    throw new OrchestrationError('validation', PERIOD_END_CANCEL_REFUSAL)
  }
  return { ...existing, stripeSubscriptionId }
}

/**
 * The policy for changes made through a Stripe customer's own tools, such as the billing portal.
 * One customer can hold an organization's sponsored subscription and its owner's personal one, so
 * a live sponsorship on any of the customer's subscriptions governs, whichever reference opened
 * the session. Starts from the sponsorships, which are few, rather than scanning subscriptions.
 */
export async function getStripeCustomerBillingPolicy(
  executor: DbOrTx,
  stripeCustomerId: string
): Promise<BillingPolicy> {
  const [row] = await executor
    .select({ subscription, sponsorship: subscriptionSponsorship })
    .from(subscriptionSponsorship)
    .innerJoin(subscription, eq(subscription.id, subscriptionSponsorship.subscriptionId))
    .where(
      and(
        eq(subscription.stripeCustomerId, stripeCustomerId),
        isNull(subscriptionSponsorship.continuedAt),
        or(
          isNull(subscription.status),
          notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
        )
      )
    )
    .limit(1)
  return billingPolicy(row?.subscription ?? null, row?.sponsorship ?? null)
}

/**
 * The policy for changes a user makes through their own Stripe customer: refused while an
 * organization they own holds a sponsorship, including one still being issued, whose subscription
 * row has no Stripe customer yet for {@link getStripeCustomerBillingPolicy} to find.
 */
export async function getUserCustomerBillingPolicy(
  executor: DbOrTx,
  userId: string,
  stripeCustomerId: string | null
): Promise<BillingPolicy> {
  const owned = await executor
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.role, 'owner')))
  for (const { organizationId } of owned) {
    const { policy } = await getOrganizationBillingPolicy(executor, organizationId)
    if (policy.sponsorship) return policy
  }
  return stripeCustomerId
    ? getStripeCustomerBillingPolicy(executor, stripeCustomerId)
    : billingPolicy(null, null)
}
