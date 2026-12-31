import { permissionKind } from '@/lib/access-requests/application/kinds/permission'
import { decisionFromPreview } from '@/lib/access-requests/application/kinds/shared'
import type { AccessRequestKindResolver } from '@/lib/access-requests/application/kinds/types'
import {
  applyMembershipRequest,
  assertNotPartyToRequest,
  loadMembershipPreview,
  lockMembershipRequest,
} from '@/lib/access-requests/application/membership-review'
import { actingUserId } from '@/lib/access-requests/application/principal'
import {
  isWorkspaceMembershipTarget,
  type StoredAccessRequestTarget,
  type WorkspaceMembershipTarget,
} from '@/lib/access-requests/targets'
import { OrchestrationError } from '@/lib/core/orchestration/types'

function membershipTarget(target: StoredAccessRequestTarget): WorkspaceMembershipTarget {
  if (!isWorkspaceMembershipTarget(target))
    throw new OrchestrationError('internal', 'Not a workspace membership request')
  return target
}

/**
 * A workspace admin's invitation that needed approval: approval adds the requester to the
 * workspace at the requested permission, or the lower one the approver passes as `permission`.
 * Neither the person it adds nor the admin who filed it may resolve it.
 */
export const workspaceMembershipKind: AccessRequestKindResolver = {
  label: 'workspace membership',
  applyFields: ['permission'],
  prepare: async () => ({}),
  lock: (executor, row, target) => lockMembershipRequest(executor, row, membershipTarget(target)),
  assertMayResolve: assertNotPartyToRequest,
  async review({ executor, row, target, actor, lockingTx, locked }) {
    if (lockingTx && !locked)
      throw new OrchestrationError('conflict', 'This request changed. Review it again.')
    const preview = await loadMembershipPreview(
      lockingTx ?? executor,
      row,
      membershipTarget(target),
      actor
    )
    return {
      preview,
      async apply({ executor: tx, decision, source }) {
        if (!locked)
          throw new OrchestrationError('conflict', 'This request changed. Review it again.')
        const { appliedPermission, result } = await applyMembershipRequest(
          tx,
          row,
          preview,
          locked,
          decision.permission,
          source
        )
        return {
          decision: decisionFromPreview(preview, {
            membership: { ...preview.membership, appliedPermission },
          }),
          reconcile:
            result.outcome === 'unchanged'
              ? undefined
              : { workspaceId: locked.locks.workspaceId, actorUserId: actingUserId(source.actor) },
        }
      },
    }
  },
  presentFulfilled: (decision, common) =>
    decision.membership
      ? {
          ...common,
          resolutionKind: 'workspace_membership',
          group: null,
          currentLimitCredits: null,
          membership: decision.membership,
        }
      : permissionKind.presentFulfilled(decision, common),
}
