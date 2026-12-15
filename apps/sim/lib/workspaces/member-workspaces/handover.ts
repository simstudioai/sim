import { workspace } from '@sim/db/schema'
import { and, inArray, isNotNull } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { revokeWorkspaceCredentialMembershipsTx } from '@/lib/credentials/access'
import type { DbTransaction } from '@/lib/db/types'
import { removeWorkspaceSkillMembershipsTx } from '@/lib/skills/access'
import { reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx } from '@/lib/workspaces/resource-handoff'

/**
 * Retiring hands nothing over, so a returning member gets their workspace back exactly. Anything
 * that ends a retirement other than that return (a transfer to someone else, an organization
 * move or detach) hands the departed member's resources, credentials and skills in it over first,
 * as leaving does for an ordinary workspace. Takes project locks, then workspace rows, the order
 * archiving takes.
 */
export async function handOverRetiredWorkspacesTx(
  tx: DbTransaction,
  workspaceIds: string[]
): Promise<void> {
  if (workspaceIds.length === 0) return
  const retired = await tx
    .select({ id: workspace.id, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(
      and(
        inArray(workspace.id, workspaceIds),
        isNotNull(workspace.retiredAt),
        isNotNull(workspace.memberUserId)
      )
    )
  for (const { id, memberUserId } of retired) {
    if (!memberUserId) continue
    const handoff = await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
      tx,
      workspaceIds: [id],
      departingUserId: memberUserId,
    })
    if (handoff.unresolved.length > 0) {
      throw new OrchestrationError(
        'conflict',
        'The organization owner must be able to take over the departed member’s resources first'
      )
    }
    await revokeWorkspaceCredentialMembershipsTx(tx, [id], memberUserId)
    await removeWorkspaceSkillMembershipsTx(tx, [id], memberUserId)
  }
}
