import { acquireAdvisoryXactLock, setLockTimeout } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'

const USER_BILLING_IDENTITY_LOCK_TIMEOUT_MS = 5_000

/**
 * Serializes every mutation that can change whether a user is personally or
 * organization billed. Organization locks alone are insufficient because a
 * personal credit grant does not have an organization id when it begins.
 */
export async function acquireUserBillingIdentityLock(
  tx: DbTransaction,
  userId: string
): Promise<void> {
  await setLockTimeout(tx, USER_BILLING_IDENTITY_LOCK_TIMEOUT_MS)
  await acquireAdvisoryXactLock(tx, 'user_billing_identity', userBillingIdentityLockKey(userId))
}

/** The advisory lock key {@link acquireUserBillingIdentityLock} takes, for callers taking it in a set. */
export const userBillingIdentityLockKey = (userId: string) => `user-billing-identity:${userId}`
