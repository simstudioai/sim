import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import {
  acquireOrganizationMutationLock,
  type OrganizationLockMode,
} from '@/lib/billing/organizations/membership'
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
 * the caller already holds it), so the plan it reads cannot change before the join commits; a
 * plan change takes it exclusively, so `shared` protects the read as well.
 */
export async function resolveOrganizationSeatPolicyTx(
  tx: DbTransaction,
  organizationId: string,
  organizationLock: OrganizationLockMode = 'exclusive'
): Promise<{ skipSeatValidation?: true; organizationSubscriptionId?: string }> {
  await acquireOrganizationMutationLock(tx, organizationId, organizationLock)
  const { subscription, policy } = await getOrganizationBillingPolicy(tx, organizationId)

  return {
    ...(isTeam(subscription?.plan) && policy.seats === 'on-demand'
      ? { skipSeatValidation: true as const }
      : {}),
    ...(subscription?.id ? { organizationSubscriptionId: subscription.id } : {}),
  }
}
