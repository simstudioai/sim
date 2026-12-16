import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { AccessRequestKindResolver } from '@/ee/access-requests/lib/application/kinds/types'
import {
  applyMembershipRequest,
  assertNotPartyToRequest,
  loadMembershipPreview,
  lockMembershipRequest,
} from '@/ee/access-requests/lib/application/membership-review'
import { actingUserId } from '@/ee/access-requests/lib/application/principal'
import { storedAccessRequestDecisionSchema } from '@/ee/access-requests/lib/schemas'
import {
  isWorkspaceMembershipTarget,
  type StoredAccessRequestTarget,
  type WorkspaceMembershipTarget,
} from '@/ee/access-requests/lib/targets'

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
  applyField: 'permission',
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
          decision: storedAccessRequestDecisionSchema.parse({
            resolutionKind: preview.resolutionKind,
            changes: [],
            impact: preview.impact,
            group: null,
            currentLimitCredits: null,
            newLimitCredits: null,
            fingerprint: preview.fingerprint,
            membership: { ...preview.membership, appliedPermission },
          }),
          ...(result.outcome === 'unchanged'
            ? {}
            : {
                reconcile: {
                  workspaceId: locked.locks.workspaceId,
                  actorUserId: actingUserId(source.actor),
                },
              }),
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
      : {
          ...common,
          resolutionKind: 'permission',
          group: decision.group,
          currentLimitCredits: null,
        },
}
