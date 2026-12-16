import type { PermissionType } from '@sim/platform-authz/workspace'
import { isOrganizationCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import {
  getEffectiveWorkspacePermission,
  getUsersWithPermissions,
  getWorkspaceWithOwner,
  isOrganizationAdminOrOwner,
  type WorkspaceMemberWithRole,
  type WorkspaceWithOwner,
} from '@/lib/workspaces/permissions/utils'

/**
 * Whether a workspace roster may name organization admins who hold no grant in the workspace.
 * Those identities are organization directory data, so they follow the directory's own rule:
 * organization admins always see them, everyone else only while the directory is available. A
 * caller with no user, such as a workspace API key, is never an organization admin.
 *
 * permission-group-enforced: organization.member_directory — inherited admins in workspace rosters.
 */
export async function canViewInheritedAdmins(
  organizationId: string | null,
  viewerUserId: string | undefined
): Promise<boolean> {
  if (!organizationId) return true
  if (viewerUserId && (await isOrganizationAdminOrOwner(viewerUserId, organizationId))) return true
  return !(await isOrganizationCapabilityWithheld(organizationId, 'organization.member_directory'))
}

interface WorkspacePermissionsForViewer {
  users: WorkspaceMemberWithRole[]
  total: number
  viewer: {
    userId: string
    isAdmin: boolean
    permissionType: PermissionType
  }
}

/**
 * Builds the workspace-permissions payload after the caller has already
 * authorized the viewer against the same workspace resource.
 *
 * This avoids repeating the effective-permission read in server-render prefetch
 * paths. Callers must pass the permission returned by `checkWorkspaceAccess`; API
 * boundaries should use {@link getWorkspacePermissionsForViewer} instead.
 */
export async function getWorkspacePermissionsForAuthorizedViewer(
  workspaceId: string,
  userId: string,
  permission: PermissionType,
  resolvedWorkspace?: WorkspaceWithOwner
): Promise<WorkspacePermissionsForViewer> {
  const ws = resolvedWorkspace ?? (await getWorkspaceWithOwner(workspaceId))
  const [members, includeInheritedAdmins] = await Promise.all([
    ws ? getUsersWithPermissions(workspaceId, ws) : [],
    canViewInheritedAdmins(ws?.organizationId ?? null, userId),
  ])
  const users = includeInheritedAdmins ? members : members.filter((row) => row.hasWorkspaceGrant)

  return {
    users,
    total: users.length,
    viewer: { userId, isAdmin: permission === 'admin', permissionType: permission },
  }
}

/**
 * Builds the workspace permissions payload for a viewer: the members they may see plus
 * the viewer's own resolved permission. Shared by `GET /api/workspaces/[id]/permissions`
 * and the sidebar prefetch so the two never drift.
 *
 * @param workspaceId - The workspace ID to build permissions for
 * @param userId - The viewer's user ID
 * @returns The permissions payload, or `null` if the workspace doesn't exist or the viewer lacks access
 */
export async function getWorkspacePermissionsForViewer(
  workspaceId: string,
  userId: string
): Promise<WorkspacePermissionsForViewer | null> {
  const ws = await getWorkspaceWithOwner(workspaceId)
  if (!ws) return null

  const permission = await getEffectiveWorkspacePermission(userId, ws)
  if (permission === null) return null

  return getWorkspacePermissionsForAuthorizedViewer(workspaceId, userId, permission, ws)
}
