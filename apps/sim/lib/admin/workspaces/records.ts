import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * The workspace an Admin operation acts on, or a 404. `includeArchived` decides whether an
 * archived workspace counts as found.
 */
export async function requireAdminWorkspace(
  workspaceId: string,
  { includeArchived }: { includeArchived: boolean }
) {
  const [found] = await db
    .select({
      id: workspace.id,
      name: workspace.name,
      ownerId: workspace.ownerId,
      billedAccountUserId: workspace.billedAccountUserId,
    })
    .from(workspace)
    .where(
      includeArchived
        ? eq(workspace.id, workspaceId)
        : and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt))
    )
    .limit(1)
  if (!found) throw new OrchestrationError('not_found', 'Workspace not found')
  return found
}
