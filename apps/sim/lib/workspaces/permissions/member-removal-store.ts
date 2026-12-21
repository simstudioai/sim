import type { AuditActor } from '@sim/audit'
import { db } from '@sim/db'
import { member, permissions, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq } from 'drizzle-orm'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { TransactionRetryRequestedError } from '@/lib/db/transaction'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { lockOrganizationMemberRows } from '@/lib/organizations/members/locks'
import { lockProjectsForResourceDepartureTx } from '@/lib/projects/resource-handoff'
import { revokeWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import {
  assertAnotherExplicitWorkspaceAdmin,
  boundWorkspacePermissionLockWaits,
  withWorkspacePermissionTransaction,
} from '@/lib/workspaces/permissions/management-store'
import { isOrganizationAdminOrOwner } from '@/lib/workspaces/permissions/utils'
import { WorkspaceBillingAccountRemovalError } from '@/lib/workspaces/utils'
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'

const logger = createLogger('WorkspaceMemberRemoval')

class WorkspaceChangedDuringRemovalError extends TransactionRetryRequestedError {
  constructor() {
    super('The workspace changed organizations or billed account while a member was being removed')
    this.name = 'WorkspaceChangedDuringRemovalError'
  }
}

/**
 * Removes workspace access and best-effort reconciles the remaining organization membership.
 * Every guard reads under the workspace row lock, in the transaction that revokes, so two
 * concurrent writers cannot each leave the other as the last explicit admin. The departing
 * member's and the billed account's organization `member` rows are locked before the workspace
 * row, the order every writer of workspace access keeps.
 */
export async function removeWorkspaceMemberRecord(
  workspaceId: string,
  userId: string,
  actor: AccessRequestActor,
  auditActor: AuditActor,
  spareSessionId?: string
) {
  const isSelf = actor.kind === 'user' && actor.userId === userId

  const { workspaceRow, userPermission, revocation } = await withWorkspacePermissionTransaction(
    workspaceId,
    async (tx) => {
      /**
       * The workspace's invitation key first, as every writer of its membership takes it, so a
       * writer that locks the workspace row before a member row waits here instead of crossing
       * the member row taken below. Projects before the workspace row, the order
       * `revokeWorkspaceAccessTx` takes them in.
       */
      await acquireInvitationMutationLocks(tx, { invitationIds: [], workspaceIds: [workspaceId] })
      await boundWorkspacePermissionLockWaits(tx)
      await lockProjectsForResourceDepartureTx(tx, [workspaceId])
      /**
       * The departing member's row and the billed account's, which the resource handoff reads as
       * the successor, in one ordered statement before the workspace row.
       */
      const [unlocked] = await tx
        .select({
          organizationId: workspace.organizationId,
          billedAccountUserId: workspace.billedAccountUserId,
        })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
        .limit(1)
      if (unlocked?.organizationId)
        await lockOrganizationMemberRows(
          tx,
          unlocked.organizationId,
          unlocked.billedAccountUserId ? [userId, unlocked.billedAccountUserId] : [userId]
        )
      const [workspaceRow] = await tx
        .select({
          ownerId: workspace.ownerId,
          billedAccountUserId: workspace.billedAccountUserId,
          organizationId: workspace.organizationId,
          memberUserId: workspace.memberUserId,
        })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
        .for('update')
        .limit(1)

      /** The organization's authority holds only while the locked workspace is still its own. */
      if (
        !workspaceRow ||
        (actor.kind === 'organization_api_key' &&
          workspaceRow.organizationId !== actor.organizationId)
      ) {
        throw new OrchestrationError('not_found', 'Workspace not found')
      }
      /**
       * A move cannot land here (every writer of `workspace.organizationId` holds the invitation
       * key taken above), but the billed account can change without it: a fresh attempt locks the
       * member rows the workspace row now names.
       */
      if (
        workspaceRow.organizationId !== (unlocked?.organizationId ?? null) ||
        workspaceRow.billedAccountUserId !== (unlocked?.billedAccountUserId ?? null)
      )
        throw new WorkspaceChangedDuringRemovalError()

      if (workspaceRow.billedAccountUserId === userId) {
        throw new OrchestrationError(
          'validation',
          'Cannot remove the workspace billing account. Please reassign billing first.'
        )
      }

      /** A member workspace follows its member's organization membership; nobody else removes them. */
      if (!isSelf && workspaceRow.memberUserId === userId) {
        throw new OrchestrationError(
          'conflict',
          "A member workspace's member cannot be removed from it. Remove them from the organization instead."
        )
      }

      /**
       * Organization admins hold workspace admin across the whole organization
       * through `member.role`, not through a `permissions` row, so removal has
       * nothing to revoke. Left to fall through, the two shapes failed in two
       * different ways: with no row it answered "user not found in workspace"
       * about someone listed as an Admin on the very screen the caller clicked
       * from, and with a row it deleted a grant the derived one immediately
       * replaced — while the seat reconciliation below counts rows only, so
       * that no-op could still drop the admin's organization membership.
       *
       * Mirrored by `workspaceMemberRemovalLockReason` on the client, and by the
       * same guard on `PATCH /api/workspaces/[id]/permissions`, which refuses to
       * re-role an organization admin for the same reason. The role is read under a
       * shared lock, so a concurrent promotion waits for this removal or is seen by it.
       */
      if (
        workspaceRow.organizationId &&
        (await isOrganizationAdminOrOwner(userId, workspaceRow.organizationId, tx, 'share'))
      ) {
        throw new OrchestrationError(
          'validation',
          isSelf
            ? 'Organization admins are automatically workspace admins. Change your organization role to leave this workspace.'
            : 'Organization admins are automatically workspace admins. Change their organization role to remove them from this workspace.'
        )
      }

      /** Only an existing collaborator or the workspace owner can be removed. */
      const [userPermission] = await tx
        .select({ permissionType: permissions.permissionType })
        .from(permissions)
        .where(
          and(
            eq(permissions.userId, userId),
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, workspaceId)
          )
        )
        .for('update')
        .limit(1)

      const isRemovingWorkspaceOwner = workspaceRow.ownerId === userId
      if (!userPermission && !isRemovingWorkspaceOwner) {
        throw new OrchestrationError('not_found', 'User not found in workspace')
      }

      /** An owner removal hands the workspace to the billing account, which keeps Admin. */
      if (userPermission?.permissionType === 'admin' && !isRemovingWorkspaceOwner) {
        await assertAnotherExplicitWorkspaceAdmin(tx, workspaceId, [userId])
      }

      const revocation = await revokeWorkspaceAccessTx(tx, { workspaceId, userId })
      if (!revocation.revoked) throw new WorkspaceBillingAccountRemovalError()
      return { workspaceRow, userPermission, revocation }
    }
  )
  const organizationId = workspaceRow.organizationId
  const { ownershipTransferred } = revocation
  deliverRunStops(revocation.stoppedRuns)

  /**
   * Seats are tied to organization membership (one per member), so a
   * single-workspace removal only drops a seat when it leaves the member
   * with no access to any of the org's workspaces — at which point their
   * org membership is removed too. Members still in other org workspaces
   * keep their membership and seat.
   */
  let organizationRemoval = false
  let seatReduction: Awaited<ReturnType<typeof reconcileOrganizationSeats>> | null = null

  let reconciliationPending = false
  try {
    if (organizationId && userId !== workspaceRow.billedAccountUserId) {
      const [orgMembership] = await db
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        .limit(1)

      if (orgMembership) {
        /**
         * Remove the org membership + seat only when this is the member's last
         * access to any org workspace. The remaining-access check and the
         * deletion happen atomically under a `(user, org)` advisory lock inside
         * `removeUserFromOrganization` (`requireNoOrgWorkspaceAccess`), so a
         * concurrent invite acceptance can't be raced into a "workspace access
         * but no org membership" state.
         */
        const removal = await removeUserFromOrganization({
          userId,
          organizationId,
          memberId: orgMembership.id,
          requireNoOrgWorkspaceAccess: true,
          /** Leaving a workspace must not sign the leaver out of Sim. */
          ...(spareSessionId ? { spareSessionId } : {}),
        })
        /** The workspace's runs were delivered with the revocation above. */
        const delivered = new Set(revocation.stoppedRuns.map((run) => run.streamId))
        deliverRunStops(removal.stoppedRuns.filter((run) => !delivered.has(run.streamId)))

        if (removal.success && removal.removed) {
          organizationRemoval = true
          try {
            seatReduction = await reconcileOrganizationSeats({
              organizationId,
              reason: 'member-removed',
              ...(actor.kind === 'user'
                ? { actor: { userId: actor.userId, audit: auditActor } }
                : {}),
            })
          } catch (seatError) {
            reconciliationPending = true
            logger.error('Failed to reduce seats after workspace member removal', {
              organizationId,
              workspaceId,
              removedUserId: userId,
              error: seatError,
            })
          }
        } else if (!removal.success) {
          reconciliationPending = true
          logger.error('Failed to remove org membership after last workspace removal', {
            organizationId,
            workspaceId,
            removedUserId: userId,
            error: removal.error,
          })
        }
      }
    }
  } catch (error) {
    reconciliationPending = true
    logger.error('Organization membership needs reconciliation after workspace removal', {
      workspaceId,
      organizationId,
      userId,
      error,
    })
  }
  return {
    success: true as const,
    removedUserId: userId,
    removedUserRole: userPermission?.permissionType ?? 'owner',
    selfRemoval: isSelf,
    ownershipTransferred,
    organizationRemoval,
    seatReduction,
    reconciliationPending,
  }
}
