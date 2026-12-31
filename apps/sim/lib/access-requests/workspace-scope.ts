import { workspace } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Whether people can be added to a workspace: `live` when they can, `gone` when it was archived or
 * left the organization, `retired` when its member left, and `member` for a member workspace, whose
 * access belongs to its member.
 */
export type WorkspaceScopeState = 'live' | 'gone' | 'retired' | 'member'

export interface WorkspaceScope {
  name: string | null
  state: WorkspaceScopeState
}

/** The workspace a membership request adds someone to, as it stands in `organizationId`. */
export async function loadWorkspaceScope(
  executor: DbOrTx,
  workspaceId: string,
  organizationId: string,
  options: { lock?: 'share' | 'update' } = {}
): Promise<WorkspaceScope> {
  const query = executor
    .select({
      name: workspace.name,
      organizationId: workspace.organizationId,
      archivedAt: workspace.archivedAt,
      retiredAt: workspace.retiredAt,
      memberUserId: workspace.memberUserId,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
  const [row] = options.lock ? await query.for(options.lock).limit(1) : await query.limit(1)
  if (!row || row.organizationId !== organizationId) return { name: null, state: 'gone' }
  if (row.archivedAt) return { name: row.name, state: 'gone' }
  return {
    name: row.name,
    state: row.retiredAt ? 'retired' : row.memberUserId ? 'member' : 'live',
  }
}
