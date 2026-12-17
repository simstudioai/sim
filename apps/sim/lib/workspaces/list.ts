import { db } from '@sim/db'
import { pinnedItem, settings, type workspace as workspaceTable } from '@sim/db/schema'
import type { PermissionType } from '@sim/platform-authz/workspace'
import { and, eq } from 'drizzle-orm'
import type { PlanCategory } from '@/lib/billing/plan-helpers'
import {
  evaluateWorkspaceInvitePolicy,
  getInvitePlanCategories,
  getWorkspaceCreationPolicy,
  resolveInviteFlags,
  WORKSPACE_MODE,
  type WorkspaceCreationPolicy,
  type WorkspaceInviteFlags,
} from '@/lib/workspaces/policy'
import { presentWorkspace } from '@/lib/workspaces/response'
import { listAccessibleWorkspaceRowsForUser, type WorkspaceScope } from '@/lib/workspaces/utils'
import { listRecentWorkspaceIds, sortByVisitRecency } from '@/lib/workspaces/visits'

type WorkspaceRow = typeof workspaceTable.$inferSelect

/** Accessible workspace row decorated with the viewer's role and invite policy flags. */
type WorkspaceWithInviteFlags = ReturnType<typeof presentWorkspace> &
  WorkspaceInviteFlags & {
    role: 'owner' | 'admin' | 'member'
    permissions: PermissionType
    /**
     * The viewer's admin access to this workspace derives from their
     * organization role. `role: 'admin'` alone cannot say so — an explicit
     * workspace admin looks identical — and the two differ in what the viewer
     * can do: derived access has no permission row to give up, so leaving is
     * refused by `DELETE /api/workspaces/members/[id]`.
     */
    isOrgAdmin: boolean
    /** The viewer's own personal workspace, while it is in use. */
    isViewerMemberWorkspace: boolean
  }

/** The GET /api/workspaces payload assembled by {@link listWorkspacesForViewer}. */
export interface WorkspaceListPayload {
  /** Most recently visited first, then newest first. */
  workspaces: WorkspaceWithInviteFlags[]
  lastActiveWorkspaceId: string | null
  /** Workspace ids the viewer pinned to the top of the switcher. */
  pinnedWorkspaceIds: string[]
  creationPolicy: WorkspaceCreationPolicy
}

/**
 * Decorates accessible workspace rows with the viewer's role and per-workspace
 * invite policy flags (resolving each workspace's billed plan category once per
 * billed user / organization).
 */
async function buildWorkspacesWithInviteFlags(
  userWorkspaces: Array<{
    workspace: WorkspaceRow
    permissionType: PermissionType
    viaOrgAdmin: boolean
  }>,
  userId: string
): Promise<WorkspaceWithInviteFlags[]> {
  const nonOrgBilledUserIds = [
    ...new Set(
      userWorkspaces
        .filter(({ workspace: ws }) => ws.workspaceMode !== WORKSPACE_MODE.ORGANIZATION)
        .map(({ workspace: ws }) => ws.billedAccountUserId)
    ),
  ]
  const orgIds = [
    ...new Set(
      userWorkspaces
        .filter(
          ({ workspace: ws }) =>
            ws.workspaceMode === WORKSPACE_MODE.ORGANIZATION && ws.organizationId
        )
        .map(({ workspace: ws }) => ws.organizationId as string)
    ),
  ]
  const { byBilledUser: planCategoryByBilledUser, byOrganization: planCategoryByOrg } =
    await getInvitePlanCategories({ billedUserIds: nonOrgBilledUserIds, organizationIds: orgIds })

  return userWorkspaces.map(({ workspace: workspaceDetails, permissionType, viaOrgAdmin }) => {
    const billedPlanCategory: PlanCategory =
      workspaceDetails.workspaceMode === WORKSPACE_MODE.ORGANIZATION
        ? workspaceDetails.organizationId
          ? (planCategoryByOrg.get(workspaceDetails.organizationId) ?? 'free')
          : 'free'
        : (planCategoryByBilledUser.get(workspaceDetails.billedAccountUserId) ?? 'free')
    const invitePolicy = evaluateWorkspaceInvitePolicy(workspaceDetails, { billedPlanCategory })

    return {
      ...presentWorkspace(workspaceDetails),
      /** A retired workspace's owner only anchors its lifecycle, so they are not shown as owner. */
      role:
        workspaceDetails.ownerId === userId && !workspaceDetails.retiredAt
          ? ('owner' as const)
          : permissionType === 'admin'
            ? ('admin' as const)
            : ('member' as const),
      permissions: permissionType,
      isOrgAdmin: viaOrgAdmin,
      isViewerMemberWorkspace:
        workspaceDetails.memberUserId === userId &&
        !workspaceDetails.archivedAt &&
        !workspaceDetails.retiredAt,
      ...resolveInviteFlags(invitePolicy, workspaceDetails.billedAccountUserId === userId),
    }
  })
}

/**
 * Read-only assembly of the GET /api/workspaces payload for a viewer: accessible
 * workspaces with role/invite flags in visit order, the viewer's last active
 * workspace id, pins, and the workspace creation policy.
 *
 * Unlike the route, this performs no writes — no default-workspace creation and
 * no orphaned-workflow repair. Sidebar prefetch leaves empty lists uncached so
 * the client can still reach the route's default-workspace creation path.
 */
export async function listWorkspacesForViewer(params: {
  userId: string
  activeOrganizationId: string | null
  scope?: WorkspaceScope
}): Promise<WorkspaceListPayload> {
  const { userId, activeOrganizationId, scope = 'active' } = params

  /** Workspace pins ride along here; see `pinnedResourceTypeSchema` for why. */
  const [creationPolicy, workspaces, userSettings, workspacePins, recentIds] = await Promise.all([
    getWorkspaceCreationPolicy({ userId, activeOrganizationId }),
    listAccessibleWorkspaceRowsForUser(userId, scope, undefined, {
      omitDerivedMemberWorkspaces: true,
    }).then((rows) => buildWorkspacesWithInviteFlags(rows, userId)),
    db
      .select({ lastActiveWorkspaceId: settings.lastActiveWorkspaceId })
      .from(settings)
      .where(eq(settings.userId, userId))
      .limit(1),
    db
      .select({ resourceId: pinnedItem.resourceId })
      .from(pinnedItem)
      .where(and(eq(pinnedItem.userId, userId), eq(pinnedItem.resourceType, 'workspace'))),
    listRecentWorkspaceIds(userId),
  ])
  const orderedWorkspaces = sortByVisitRecency(workspaces, recentIds)
  const [mostRecent] = orderedWorkspaces
  const lastVisitedId = mostRecent && recentIds.includes(mostRecent.id) ? mostRecent.id : null

  return {
    workspaces: orderedWorkspaces,
    /** Visits supersede the settings column, which only predates them and may name an unlisted workspace. */
    lastActiveWorkspaceId:
      lastVisitedId ??
      orderedWorkspaces.find((ws) => ws.id === userSettings[0]?.lastActiveWorkspaceId)?.id ??
      null,
    pinnedWorkspaceIds: workspacePins.map((row) => row.resourceId),
    creationPolicy,
  }
}
