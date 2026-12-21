import type { AuditActor } from '@sim/audit'
import { db } from '@sim/db'
import { type MemberSeatClass, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import {
  acquireOrganizationUserMutationLocks,
  removeExternalUserFromOrganizationWorkspaces,
  removeUserFromOrganization,
  withInvitationSafeOrganizationAccessMutation,
  WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR,
} from '@/lib/billing/organizations/membership'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import type { StoppedRun } from '@/lib/mothership/async-runs/repository'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { requireMemberManagementAuthority } from '@/lib/organizations/members/authority'
import { changeMemberRoleTx, changeMemberSeatClassTx } from '@/lib/organizations/members/lifecycle'
import { findOrganizationMemberRecord } from '@/lib/organizations/queries'
import { WorkspaceBillingAccountRemovalError } from '@/lib/workspaces/utils'
import { assertMembershipNotScimManaged } from '@/ee/scim/lib/managed-membership'

const logger = createLogger('OrganizationMemberManager')

/** Changes a member's organization role, their seat class, or both in one transaction. */
export async function updateOrganizationMemberRecord(input: {
  organizationId: string
  userId: string
  role?: 'member' | 'admin' | 'owner'
  seatClass?: MemberSeatClass
  actorUserId: string
  /** Who the seat change's audit entry names. */
  auditActor: AuditActor
}) {
  const { organizationId, userId, role, seatClass } = input

  const update = async (
    tx: DbTransaction,
    access: { workspaceIds: string[]; invitationIds: string[] } | null
  ) => {
    await requireMemberManagementAuthority(tx, organizationId, input.actorUserId)
    const target = await findOrganizationMemberRecord(organizationId, userId, tx)
    if (!target) throw new OrchestrationError('not_found', 'Member not found')
    if (target.role === 'owner')
      throw new OrchestrationError(
        'validation',
        role ? 'Cannot change owner role' : 'The organization owner always has Platform access'
      )
    if (role === 'owner')
      throw new OrchestrationError(
        'validation',
        'Ownership transfer is not supported via this endpoint. Use POST /organizations/[id]/transfer-ownership instead.'
      )
    const stoppedRuns: StoppedRun[] = []
    const changeRole = async () => {
      if (!role) return
      await assertMembershipNotScimManaged({ organizationId, userId, executor: tx })
      const change = await changeMemberRoleTx(tx, { organizationId, userId, role })
      if (change.changed) stoppedRuns.push(...change.stoppedRuns)
    }
    /** An admin becoming Search-only is demoted first; a Search-only member is seated first. */
    if (access) await changeRole()
    const seatChange = access
      ? await changeMemberSeatClassTx(tx, { organizationId, userId, seatClass: 'search', access })
      : seatClass === 'platform'
        ? await changeMemberSeatClassTx(tx, { organizationId, userId, seatClass })
        : null
    if (seatChange) stoppedRuns.push(...seatChange.stoppedRuns)
    if (!access) await changeRole()
    return {
      member: { ...target, role: role ?? target.role, seatClass: seatClass ?? target.seatClass },
      previousRole: target.role,
      previousSeatClass: target.seatClass,
      seatClassChanged: seatChange?.changed ?? false,
      stoppedRuns,
    }
  }

  const { stoppedRuns, ...result } = await (
    seatClass === 'search'
      ? withInvitationSafeOrganizationAccessMutation(
          { userId, organizationId, scope: 'all' },
          update
        )
      : db.transaction(async (tx) => {
          await acquireOrganizationUserMutationLocks(tx, {
            userId,
            organizationIds: [organizationId],
          })
          return update(tx, null)
        })
  ).catch((error: unknown) => {
    if (error instanceof WorkspaceBillingAccountRemovalError)
      throw new OrchestrationError('validation', error.message)
    throw error
  })
  deliverRunStops(stoppedRuns)
  if (result.seatClassChanged) {
    try {
      await reconcileOrganizationSeats({
        organizationId,
        reason: 'member-seat-class-changed',
        actor: { userId: input.actorUserId, audit: input.auditActor },
      })
    } catch (error) {
      logger.error('Failed to reconcile seats after a seat class change', { organizationId, error })
    }
  }
  return result
}

export async function removeOrganizationMemberRecord({
  auditActor,
  ...input
}: {
  organizationId: string
  userId: string
  actorUserId: string
  /** Who the seat change's audit entry names. */
  auditActor: AuditActor
  spareSessionId?: string
}) {
  const target = await findOrganizationMemberRecord(input.organizationId, input.userId)
  if (!target) {
    const [external] = await db
      .select({ id: user.id, name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, input.userId))
      .limit(1)
    if (!external) throw new OrchestrationError('not_found', 'Member not found')
    /** The stopped runs are delivered, never returned to the response or audit. */
    const { stoppedRuns, ...removal } = await removeExternalUserFromOrganizationWorkspaces(input)
    deliverRunStops(stoppedRuns)
    if (!removal.success) {
      const message = removal.error || 'External workspace member not found'
      const code =
        message === 'External workspace member not found'
          ? 'not_found'
          : message === 'User is an organization member'
            ? 'conflict'
            : message === WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR
              ? 'validation'
              : 'internal'
      throw new OrchestrationError(code, message)
    }
    return {
      membershipType: 'external' as const,
      target: { userId: external.id, userName: external.name, userEmail: external.email },
      removal,
      seatReduction: null,
    }
  }
  const { stoppedRuns, ...removal } = await removeUserFromOrganization({
    ...input,
    memberId: target.id,
    onError: 'throw',
  })
  deliverRunStops(stoppedRuns)
  if (!removal.success) {
    const message = removal.error || 'Failed to remove user from organization'
    const code =
      message === 'Member not found'
        ? 'not_found'
        : message === 'Cannot remove organization owner' ||
            message === WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR
          ? 'validation'
          : 'internal'
    throw new OrchestrationError(code, message)
  }
  let seatReduction: Awaited<ReturnType<typeof reconcileOrganizationSeats>>
  try {
    seatReduction = await reconcileOrganizationSeats({
      organizationId: input.organizationId,
      reason: 'member-removed',
      actor: { userId: input.actorUserId, audit: auditActor },
    })
  } catch (error) {
    logger.error('Failed to reduce seats after member removal', {
      organizationId: input.organizationId,
      error,
    })
    seatReduction = { changed: false, reason: 'Failed to reduce seats after member removal' }
  }
  return { membershipType: 'internal' as const, target, removal, seatReduction }
}
