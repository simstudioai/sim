import { db } from '@sim/db'
import { organization, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq, sql } from 'drizzle-orm'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import type { DbClient, DbOrTx } from '@/lib/db/types'

const logger = createLogger('CreditBalance')

/**
 * Read credit balance directly from a known entity (user or organization).
 * Use this in webhook / admin paths that already know the target entity —
 * unlike `getCreditBalance(userId)` it does not route through
 * `getHighestPrioritySubscription`, so callers don't need to resolve the
 * org owner as a user-id proxy.
 */
export async function getCreditBalanceForEntity(
  entityType: 'user' | 'organization',
  entityId: string,
  executor: DbClient = db
): Promise<number> {
  if (entityType === 'organization') {
    const rows = await executor
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, entityId))
      .limit(1)
    return rows.length > 0 ? toNumber(toDecimal(rows[0].creditBalance)) : 0
  }

  const rows = await executor
    .select({ creditBalance: userStats.creditBalance })
    .from(userStats)
    .where(eq(userStats.userId, entityId))
    .limit(1)
  return rows.length > 0 ? toNumber(toDecimal(rows[0].creditBalance)) : 0
}

/**
 * Adds `amount` dollars of prepaid credit to a user's or organization's balance. Throws when the
 * entity has no balance row, so a paid grant is never silently lost: a webhook caller fails and is
 * retried, and inside a transaction the whole grant rolls back.
 */
export async function addCredits(
  entityType: 'user' | 'organization',
  entityId: string,
  amount: number,
  executor: DbOrTx = db
): Promise<void> {
  const updated =
    entityType === 'organization'
      ? await executor
          .update(organization)
          .set({ creditBalance: sql`${organization.creditBalance} + ${amount}` })
          .where(eq(organization.id, entityId))
          .returning({ id: organization.id })
      : await executor
          .update(userStats)
          .set({ creditBalance: sql`${userStats.creditBalance} + ${amount}` })
          .where(eq(userStats.userId, entityId))
          .returning({ id: userStats.id })

  if (updated.length === 0) {
    throw new Error(`No credit balance to add to for ${entityType} ${entityId}`)
  }
  logger.info('Added credits', { entityType, entityId, amount })
}
