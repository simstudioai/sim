import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'

/** A member's own workspace in the organization; null while they have none they can use. */
export async function findMemberWorkspace({
  organizationId,
  userId,
}: {
  organizationId: string
  userId: string
}): Promise<string | null> {
  const [row] = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNull(workspace.archivedAt),
        isNull(workspace.retiredAt)
      )
    )
  return row?.id ?? null
}
