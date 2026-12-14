import { db } from '@sim/db'
import { organization } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'

/**
 * Sets an organization's usage limit for an Admin, or clears it with null. Refuses a sponsored
 * Team, whose limit follows its allowance and prepaid credit: a direct write would let it spend
 * past what the credit funds. Decided under the organization lock a sponsorship issue also takes.
 */
export async function setOrganizationUsageLimitAsAdmin(params: {
  organizationId: string
  orgUsageLimit: string | null
}): Promise<'updated' | 'sponsored-team'> {
  return db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, params.organizationId)
    const { policy } = await getOrganizationBillingPolicy(tx, params.organizationId)
    if (policy.sponsorship === 'team') return 'sponsored-team'
    await tx
      .update(organization)
      .set({ orgUsageLimit: params.orgUsageLimit, updatedAt: new Date() })
      .where(eq(organization.id, params.organizationId))
    return 'updated'
  })
}
