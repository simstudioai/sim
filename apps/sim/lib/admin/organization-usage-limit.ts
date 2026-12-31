import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'

/**
 * Sets an organization's usage limit for an Admin, or clears it with null. Refuses a sponsored
 * Team, whose limit follows its allowance and prepaid credit: a direct write would let it spend
 * past what the credit funds. Decided under the organization lock a sponsorship issue also takes,
 * as is the `previousLimit` returned.
 */
export async function setOrganizationUsageLimitAsAdmin(params: {
  organizationId: string
  orgUsageLimit: string | null
}): Promise<{ outcome: 'updated'; previousLimit: string | null } | { outcome: 'sponsored-team' }> {
  return db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, params.organizationId)
    const { policy } = await getOrganizationBillingPolicy(tx, params.organizationId)
    if (policy.sponsorship === 'team') return { outcome: 'sponsored-team' }
    const [previous] = await tx
      .select({ orgUsageLimit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, params.organizationId))
      .limit(1)
    await tx
      .update(organization)
      .set({ orgUsageLimit: params.orgUsageLimit, updatedAt: new Date() })
      .where(eq(organization.id, params.organizationId))
    return { outcome: 'updated', previousLimit: previous?.orgUsageLimit ?? null }
  })
}
