import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { isTeam } from '@/lib/billing/plan-helpers'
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
  const { subscription, policy } = await getOrganizationBillingPolicy(tx, organizationId)

  return {
    ...(isTeam(subscription?.plan) && policy.seats === 'on-demand'
      ? { skipSeatValidation: true as const }
      : {}),
    ...(subscription?.id ? { organizationSubscriptionId: subscription.id } : {}),
  }
}
