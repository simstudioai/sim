import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { isSearchOnlyMember } from '@/lib/organizations/members/seat-class'

const logger = createLogger('MemberPlan')

/**
 * The subscription covering what a person does in `organizationId`, or outside any organization
 * without one: {@link getHighestPrioritySubscription}, except that an organization covers its
 * Search-only members inside it and nowhere else. An organization with no entitled subscription
 * covers nobody, so its Search-only members are on their own plan there as Platform members are.
 */
export async function getSubscriptionInOrganization(
  userId: string,
  organizationId: string | undefined,
  options: { onError?: 'return-null' | 'throw' } = {}
): Promise<{ plan: string; referenceId: string } | null> {
  const own = await getHighestPrioritySubscription(userId, options)
  if (!organizationId || own?.referenceId === organizationId) return own
  try {
    if (!(await isSearchOnlyMember(db, organizationId, userId))) return own
  } catch (error) {
    logger.error('Error reading the seat class for a plan', { error, userId, organizationId })
    if (options.onError === 'throw') throw error
    return own
  }
  return (await getOrganizationSubscription(organizationId, options)) ?? own
}
