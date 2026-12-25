import type { PermissionType } from '@sim/platform-authz/workspace'
import { isOrganizationCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import type { ActingSubject, PersonSubject } from '@/lib/permission-groups/governed-subject'
import {
  findWorkspaceMembers,
  getEffectiveWorkspacePermission,
  getWorkspaceWithOwner,
  isOrganizationAdminOrOwner,
  type WorkspaceMemberWithRole,
} from '@/lib/workspaces/permissions/utils'

/**
 * Whether a workspace roster may name organization admins who hold no grant in the workspace.
 * Those identities are organization directory data, so they follow the directory's own rule:
 * organization admins always see them, everyone else only while the directory is available. A
 * caller with no person, such as a workspace API key, is never an organization admin.
 *
 * permission-group-enforced: organization.member_directory — inherited admins in workspace rosters.
 */
export async function canViewInheritedAdmins(
  organizationId: string | null,
  viewer: ActingSubject
): Promise<boolean> {
  if (!organizationId) return true
  if (viewer.userId && (await isOrganizationAdminOrOwner(viewer.userId, organizationId)))
    return true
  return !(await isOrganizationCapabilityWithheld(
    organizationId,
    viewer,
    'organization.member_directory'
  ))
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
 * Builds the workspace permissions payload for a viewer: the members they may see plus
 * the viewer's own resolved permission. Backs `GET /api/workspaces/[id]/permissions`.
 *
 * @param workspaceId - The workspace ID to build permissions for
 * @param viewer - The person viewing
 * @returns The permissions payload, or `null` if the workspace doesn't exist or the viewer lacks access
 */
export async function getWorkspacePermissionsForViewer(
  workspaceId: string,
  viewer: PersonSubject
): Promise<WorkspacePermissionsForViewer | null> {
  const { userId } = viewer
  const ws = await getWorkspaceWithOwner(workspaceId)
  if (!ws) return null

  const permission = await getEffectiveWorkspacePermission(userId, ws)
  if (permission === null) return null

  const [members, includeInheritedAdmins] = await Promise.all([
    findWorkspaceMembers(workspaceId, {}, ws),
    canViewInheritedAdmins(ws.organizationId, viewer),
  ])
  const users = includeInheritedAdmins ? members : members.filter((row) => row.hasWorkspaceGrant)

  return {
    users,
    total: users.length,
    viewer: { userId, isAdmin: permission === 'admin', permissionType: permission },
  }
}
