import { db } from '@sim/db'
import { member, workspace } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq, isNull } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'

export const MANAGED_WORKSPACE_DELETION_REFUSED =
  'Only organization owners and admins can delete a workspace the organization created'

/**
 * Whether `userId` is refused deleting the workspace, or every workspace of the Project, because
 * the organization created it through its API: only the organization's owners and admins delete
 * those, not the workspace's own admins.
 */
export async function isManagedWorkspaceDeletionRefused(
  userId: string,
  target: { workspaceId: string } | { projectId: string },
  executor: DbOrTx = db
): Promise<boolean> {
  const rows = await executor
    .select({ role: member.role })
    .from(workspace)
    .leftJoin(
      member,
      and(eq(member.organizationId, workspace.organizationId), eq(member.userId, userId))
    )
    .where(
      and(
        'workspaceId' in target
          ? eq(workspace.id, target.workspaceId)
          : eq(workspace.projectId, target.projectId),
        eq(workspace.managedByOrganization, true),
        isNull(workspace.archivedAt)
      )
    )
  return rows.some((row) => !isOrgAdminRole(row.role))
}

/** Refuses a deletion {@link isManagedWorkspaceDeletionRefused} refuses. */
export async function requireManagedWorkspaceDeletionAllowed(
  userId: string,
  target: { workspaceId: string } | { projectId: string },
  executor: DbOrTx = db
): Promise<void> {
  if (await isManagedWorkspaceDeletionRefused(userId, target, executor)) {
    throw new OrchestrationError('forbidden', MANAGED_WORKSPACE_DELETION_REFUSED)
  }
}
