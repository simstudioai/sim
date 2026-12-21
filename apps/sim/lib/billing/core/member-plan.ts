import { db } from '@sim/db'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { isSearchOnlyMember } from '@/lib/organizations/members/seat-class'

/**
 * The subscription covering what a person does in `organizationId`, or outside any organization
 * without one: {@link getHighestPrioritySubscription}, except that an organization covers its
 * Search-only members inside it and nowhere else.
 */
export async function getSubscriptionInOrganization(
  userId: string,
  organizationId: string | undefined,
  options: { onError?: 'return-null' | 'throw' } = {}
): Promise<{ plan: string; referenceId: string } | null> {
  const own = await getHighestPrioritySubscription(userId, options)
  if (!organizationId || own?.referenceId === organizationId) return own
  if (!(await isSearchOnlyMember(db, organizationId, userId))) return own
  return (await getOrganizationSubscription(organizationId, options)) ?? own
}
