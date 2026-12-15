import { db } from '@sim/db'
import { member, workspace } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq } from 'drizzle-orm'

/**
 * Whether `userId` is refused deleting `workspaceId` because the organization created it through
 * its API: only the organization's owners and admins delete those, not the workspace's own admins.
 */
export async function isManagedWorkspaceDeletionRefused(
  userId: string,
  workspaceId: string
): Promise<boolean> {
  const [row] = await db
    .select({ managed: workspace.managedByOrganization, role: member.role })
    .from(workspace)
    .leftJoin(
      member,
      and(eq(member.organizationId, workspace.organizationId), eq(member.userId, userId))
    )
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  return Boolean(row?.managed) && !isOrgAdminRole(row?.role)
}
