/**
 * The record that an account still has to join the instance organization, kept from the moment the
 * account is created until it belongs to an organization. Kept apart from `instance-org` so the
 * modules that write memberships can clear it without importing that module back.
 */

import { verification } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, gt } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** How long the record waits for the account's first sign-in. An older one no longer counts. */
const POSTPONED_JOIN_TTL_MS = 365 * 24 * 60 * 60 * 1000

function postponedJoinIdentifier(userId: string): string {
  return `instance-organization-join:${userId}`
}

export async function recordPostponedJoin(executor: DbOrTx, userId: string): Promise<void> {
  const now = new Date()
  await executor.insert(verification).values({
    id: generateId(),
    identifier: postponedJoinIdentifier(userId),
    value: userId,
    expiresAt: new Date(now.getTime() + POSTPONED_JOIN_TTL_MS),
    createdAt: now,
    updatedAt: now,
  })
}

export async function hasPostponedJoin(executor: DbOrTx, userId: string): Promise<boolean> {
  const [postponed] = await executor
    .select({ id: verification.id })
    .from(verification)
    .where(
      and(
        eq(verification.identifier, postponedJoinIdentifier(userId)),
        gt(verification.expiresAt, new Date())
      )
    )
    .limit(1)
  return postponed !== undefined
}

/**
 * Called in the transaction that makes the account a member, whichever way that happens. The join
 * is then done exactly when the membership exists: a failed one is tried again, and an account
 * removed later is not added back.
 */
export async function clearPostponedJoinTx(tx: DbTransaction, userId: string): Promise<void> {
  await tx.delete(verification).where(eq(verification.identifier, postponedJoinIdentifier(userId)))
}
