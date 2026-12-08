import { subscription } from '@sim/db/schema'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isTeam } from '@/lib/billing/plan-helpers'
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  isSponsoredSubscription,
} from '@/lib/billing/subscriptions/utils'
import type { DbTransaction } from '@/lib/db/types'

/**
 * How admission into an organization treats seats.
 *
 * Team plans add a seat when someone joins; Enterprise buys a fixed number in
 * advance and must refuse beyond it, and so does a sponsored Team, whose seats
 * an admin sets. SSO just-in-time admission and directory
 * provisioning share this rule so a first sign-in and a directory push agree on
 * who fits, and both hand the same subscription id to the seat reconciliation
 * that follows a successful join. It takes the organization mutation lock first (re-entrant when
 * the caller already holds it), so the plan it reads cannot change before the join commits.
 */
export async function resolveOrganizationSeatPolicyTx(
  tx: DbTransaction,
  organizationId: string
): Promise<{ skipSeatValidation?: true; organizationSubscriptionId?: string }> {
  await acquireOrganizationMutationLock(tx, organizationId)
  const [entitled] = await tx
    .select({ id: subscription.id, plan: subscription.plan, metadata: subscription.metadata })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
    .orderBy(desc(subscription.periodStart), desc(subscription.id))
    .limit(1)

  return {
    ...(isTeam(entitled?.plan) && !isSponsoredSubscription(entitled)
      ? { skipSeatValidation: true as const }
      : {}),
    ...(entitled?.id ? { organizationSubscriptionId: entitled.id } : {}),
  }
}
