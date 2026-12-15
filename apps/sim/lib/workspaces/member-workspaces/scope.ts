import { db } from '@sim/db'
import { workspace, workspaceVisit } from '@sim/db/schema'
import { and, eq, exists, isNull, or, type SQL } from 'drizzle-orm'

/**
 * Workspaces that are not another member's member workspace, seen from `userId`. Organization
 * owners and admins reach other members' member workspaces through their role only, so explicit
 * grants and ownership never move to them.
 */
export function notAnotherMembersWorkspace(userId: string): SQL | undefined {
  return or(isNull(workspace.memberUserId), eq(workspace.memberUserId, userId))
}

/**
 * The workspaces an organization admin's own list shows: every workspace except other members'
 * member workspaces they have never opened. One they open is listed from then on, so the page
 * they are on is always in their list.
 */
export function listedForOrganizationAdmin(userId: string): SQL | undefined {
  return or(
    notAnotherMembersWorkspace(userId),
    exists(
      db
        .select({ workspaceId: workspaceVisit.workspaceId })
        .from(workspaceVisit)
        .where(and(eq(workspaceVisit.userId, userId), eq(workspaceVisit.workspaceId, workspace.id)))
    )
  )
}
