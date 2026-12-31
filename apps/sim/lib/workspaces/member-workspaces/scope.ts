import { db } from '@sim/db'
import { pinnedItem, workspace, workspaceVisit } from '@sim/db/schema'
import { and, eq, exists, gt, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm'

/**
 * How long another member's member workspace stays in an organization admin's own list after
 * they last opened it, so the list does not keep every member workspace they ever looked at.
 */
const ADMIN_LISTED_VISIT_DAYS = 30

/**
 * A member workspace, including a retired one whose member's account was deleted: deleting the
 * account clears `member_user_id`, but only member workspaces are ever retired.
 */
export const isMemberWorkspace = or(
  isNotNull(workspace.memberUserId),
  isNotNull(workspace.retiredAt)
)
export const isNotMemberWorkspace = and(isNull(workspace.memberUserId), isNull(workspace.retiredAt))

/**
 * Workspaces that are not another member's member workspace, seen from `userId`. Organization
 * owners and admins reach other members' member workspaces through their role only, so explicit
 * grants and ownership never move to them.
 */
export function notAnotherMembersWorkspace(userId: string): SQL | undefined {
  return or(isNull(workspace.memberUserId), eq(workspace.memberUserId, userId))
}

/**
 * The workspaces an organization admin's own list shows: their own active member workspace and
 * every workspace that is not a member workspace ({@link isMemberWorkspace}), plus other members'
 * member workspaces, retired ones included, they have pinned or opened in the last
 * {@link ADMIN_LISTED_VISIT_DAYS} days. Opening one stamps a fresh visit, so the page they are on
 * is always in their list.
 */
export function listedForOrganizationAdmin(userId: string): SQL | undefined {
  return or(
    isNotMemberWorkspace,
    and(eq(workspace.memberUserId, userId), isNull(workspace.retiredAt)),
    exists(
      db
        .select({ workspaceId: workspaceVisit.workspaceId })
        .from(workspaceVisit)
        .where(
          and(
            eq(workspaceVisit.userId, userId),
            eq(workspaceVisit.workspaceId, workspace.id),
            gt(
              workspaceVisit.visitedAt,
              sql`now() - make_interval(days => ${ADMIN_LISTED_VISIT_DAYS}::int)`
            )
          )
        )
    ),
    /** A workspace pin stores the workspace as both `workspaceId` and `resourceId`. */
    exists(
      db
        .select({ id: pinnedItem.id })
        .from(pinnedItem)
        .where(
          and(
            eq(pinnedItem.userId, userId),
            eq(pinnedItem.resourceType, 'workspace'),
            eq(pinnedItem.resourceId, workspace.id)
          )
        )
    )
  )
}
