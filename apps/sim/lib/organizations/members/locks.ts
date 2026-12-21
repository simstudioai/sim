import { member } from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'

/**
 * Locks `userIds`' membership rows in the organization in one statement ordered by user, and
 * returns them. Every writer of workspace access takes organization `member` rows this way, after
 * its advisory locks (member removal's include its Project locks) and first among its row locks,
 * so two writers locking the same people cannot take them in opposite orders. Users who are not
 * members return no row.
 */
export async function lockOrganizationMemberRows(
  tx: DbTransaction,
  organizationId: string,
  userIds: readonly string[]
) {
  return tx
    .select({
      id: member.id,
      userId: member.userId,
      role: member.role,
      seatClass: member.seatClass,
      createdAt: member.createdAt,
    })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), inArray(member.userId, [...userIds])))
    .orderBy(member.userId)
    .for('update')
}
