import { db } from '@sim/db'
import { organization, workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { isMemberWorkspaceOrganizationEntitled } from '@/lib/workspaces/member-workspaces/provision'

/** A member's own workspace in the organization; null while they have none they can use. */
export async function findMemberWorkspace(
  { organizationId, userId }: { organizationId: string; userId: string },
  executor: DbOrTx = db
): Promise<string | null> {
  const [row] = await executor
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

/**
 * Whether members without a workspace of their own are given one: the setting is on and the plan
 * still has it. Those who have one keep it.
 */
export async function areMemberWorkspacesEnabled(organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: organization.memberWorkspacesEnabled })
    .from(organization)
    .where(eq(organization.id, organizationId))
  return row?.enabled === true && isMemberWorkspaceOrganizationEntitled(organizationId)
}
