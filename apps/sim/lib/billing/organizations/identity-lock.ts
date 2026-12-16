import { sql } from 'drizzle-orm'
import { acquireAdvisoryXactLock, acquireAdvisoryXactLocks } from '@/lib/db/advisory-locks'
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
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${USER_BILLING_IDENTITY_LOCK_TIMEOUT_MS}ms`}, true)`
  )
  await acquireAdvisoryXactLock(tx, 'user_billing_identity', `user-billing-identity:${userId}`)
}

const ORGANIZATION_MUTATION_LOCK_TIMEOUT_MS = 5_000

/**
 * The one key both organization-mutation lock modes take. Shared holders exclude exclusive
 * holders only while the two modes lock the same key, so it is built in this one place.
 */
const organizationMutationKey = (organizationId: string) =>
  `organization-mutation:${organizationId}`

/** Serializes organization-wide owner, seat, move, and membership decisions. */
export async function acquireOrganizationMutationLock(
  tx: DbTransaction,
  organizationId: string
): Promise<void> {
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${ORGANIZATION_MUTATION_LOCK_TIMEOUT_MS}ms`}, true)`
  )
  await acquireAdvisoryXactLock(
    tx,
    'organization_mutation',
    organizationMutationKey(organizationId)
  )
}

/**
 * Holds off everything {@link acquireOrganizationMutationLock} serializes, without holding off
 * others that take this. For a transaction that locks several memberships, which would otherwise
 * deadlock with one that changes them.
 */
export async function acquireSharedOrganizationMutationLock(
  tx: DbTransaction,
  organizationId: string
): Promise<void> {
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${ORGANIZATION_MUTATION_LOCK_TIMEOUT_MS}ms`}, true)`
  )
  await acquireAdvisoryXactLocks(tx, 'organization_mutation', [
    { key: organizationMutationKey(organizationId), shared: true },
  ])
}
