import { compareStrings } from '@sim/utils/string'
import type { HighestPrioritySubscription } from '@/lib/billing/core/plan'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import { isOrgScopedSubscription } from '@/lib/billing/subscriptions/utils'

/**
 * Converts a legacy user/subscription pair to the counter entity used by
 * storage internals.
 */
export function getLegacyStorageBillingEntity(
  userId: string,
  subscription: HighestPrioritySubscription | null
): BillingEntity {
  return isOrgScopedSubscription(subscription, userId) && subscription
    ? { type: 'organization', id: subscription.referenceId }
    : { type: 'user', id: userId }
}

/** The `type:id` key storage counters use to group and order payers. */
export function getStoragePayerKey(payer: Readonly<BillingEntity>): string {
  return `${payer.type}:${payer.id}`
}

/** Orders payer keys users first, then by id, so payer locks are always taken in one order. */
export function compareStoragePayerKeys(left: string, right: string): number {
  const [leftType, leftId] = left.split(':', 2)
  const [rightType, rightId] = right.split(':', 2)
  if (leftType !== rightType) {
    return leftType === 'user' ? -1 : 1
  }
  return compareStrings(leftId, rightId)
}
