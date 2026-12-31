import { member, type MemberSeatClass, workspace } from '@sim/db/schema'
import { isOrgAdminRole, isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** Refuses a Search-only owner or admin, whichever of the two is being changed. */
export function assertRoleFitsSeatClass(
  role: string,
  seatClass: MemberSeatClass | undefined
): void {
  if (isOrgAdminRole(role) && isSearchOnlySeat(seatClass)) {
    throw new OrchestrationError(
      'conflict',
      'Owners and admins can’t be Search-only. Use Platform access for an admin, or the Member role for a Search-only member.'
    )
  }
}

/** Refuses workspace access for a Search-only member of the organization that owns the workspace. */
export function assertSeatClassAllowsWorkspaces(seatClass: MemberSeatClass | undefined): void {
  if (isSearchOnlySeat(seatClass)) {
    throw new OrchestrationError(
      'conflict',
      'Search-only members can’t be added to workspaces. Give them Platform access first.'
    )
  }
}

/**
 * {@link assertSeatClassAllowsWorkspaces} for a writer that has only the workspace. Holds the member
 * row until commit, so a switch to Search-only waits and then takes back what this one grants.
 */
export async function assertCanHoldWorkspaceAccess(
  tx: DbTransaction,
  workspaceId: string,
  userId: string
): Promise<void> {
  const [row] = await tx
    .select({ seatClass: member.seatClass })
    .from(member)
    .innerJoin(workspace, eq(workspace.organizationId, member.organizationId))
    .where(and(eq(workspace.id, workspaceId), eq(member.userId, userId)))
    .for('share', { of: member })
    .limit(1)
  assertSeatClassAllowsWorkspaces(row?.seatClass)
}

/** Whether the person is a Search-only member of the organization. */
export async function isSearchOnlyMember(
  executor: DbOrTx,
  organizationId: string,
  userId: string
): Promise<boolean> {
  const [row] = await executor
    .select({ seatClass: member.seatClass })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1)
  return isSearchOnlySeat(row?.seatClass)
}
