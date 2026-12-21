import { invitation, member } from '@sim/db/schema'
import { and, count, eq, ne, type SQL, sql } from 'drizzle-orm'
import type { DbClient, DbOrTx } from '@/lib/db/types'

/** Rows of `member` that use a seat. Every seat count goes through this; a roster never does. */
export const memberUsesSeat = ne(member.seatClass, 'search')

/** Rows of `invitation` whose acceptance would use a seat, as {@link memberUsesSeat} decides it. */
export const invitationUsesSeat = ne(invitation.seatClass, 'search')

/** {@link memberUsesSeat} as an aggregate, for a query that also counts or lists every member. */
export const memberSeatCount: SQL<number> =
  sql`count(${member.id}) filter (where ${memberUsesSeat})`.mapWith(Number)

/** The seats an organization's committed members use. */
export async function countMemberSeats(
  executor: DbClient | DbOrTx,
  organizationId: string
): Promise<number> {
  const [row] = await executor
    .select({ value: count() })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), memberUsesSeat))
  return row?.value ?? 0
}
