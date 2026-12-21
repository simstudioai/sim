import { invitation, member, scimConnection, scimUser, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import {
  acquireOrganizationUserMutationLocks,
  admitMemberToSeatTx,
  endOrganizationWorkspaceAccessTx,
  type OrganizationLockMode,
} from '@/lib/billing/organizations/membership'
import { MEMBER_BILLING_RECONCILIATION_EVENT_TYPE } from '@/lib/billing/organizations/membership-reconciliation-event'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { endRecordingOnLeaving } from '@/lib/meetings/recording'
import { stopLiveRunsTx, type StoppedRun } from '@/lib/mothership/async-runs/repository'
import { revokeUserSessionsTx } from '@/lib/organizations/members/revocation'
import { assertRoleFitsSeatClass } from '@/lib/organizations/members/seat-class'
import { stopRunsWithoutWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import { cancelPendingAccessRequestsTx } from '@/ee/access-requests/lib/filing'
import { SCIM_DEFERRED_PROJECTION_EVENT } from '@/ee/scim/lib/projection/events'

const logger = createLogger('OrganizationMemberLifecycle')

/**
 * Member lifecycle primitives shared by the settings UI and directory
 * provisioning: suspension, role changes, and seat class changes. Removal lives with the billing
 * membership primitives; live-access revocation lives in `revocation.ts`.
 */

/**
 * Who applied a suspension. A source only ever lifts its own, so a second source
 * added later cannot have its suspensions undone by a directory sync.
 */
export type SuspensionSource = 'scim'

export interface SuspendMemberResult {
  suspended: boolean
  sessionsRevoked: number
  /** Deliver these durable Stops only after the suspension commits. */
  stoppedRuns: StoppedRun[]
}

/**
 * Suspends an account: sign-in is refused, API keys stop authenticating, and
 * everything the person owns is left exactly as it was.
 *
 * Deliberately not the platform ban. A ban runs `disableUserResources`, which
 * archives every workspace the user owns and deletes their API keys, and there
 * is no server-side path to undo it. A directory deactivation is routine and
 * reversible — someone on leave, or moved between teams — so it must not destroy
 * the work they own. That includes their API keys: the key rows stay, and the
 * authentication paths refuse them while `suspendedAt` is set. Reactivation
 * permits new runs; already admitted Chat runs are durably stopped.
 */
export async function suspendMemberTx(
  tx: DbTransaction,
  params: {
    userId: string
    organizationId: string
    source: SuspensionSource
    /**
     * `shared` is enough: suspension changes one person, its owner guard reads a role only the
     * exclusive lock changes, and it is ordered against that person's run admissions by their
     * user row. A caller already holding the lock shared must pass it, never upgrade.
     */
    organizationLock?: OrganizationLockMode
  }
): Promise<SuspendMemberResult> {
  await acquireOrganizationUserMutationLocks(tx, {
    userId: params.userId,
    organizationIds: [params.organizationId],
    organizationLock: params.organizationLock,
  })

  const [membership] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, params.organizationId), eq(member.userId, params.userId)))
    .limit(1)
  if (!membership) throw new OrchestrationError('not_found', 'Member not found')
  if (membership.role === 'owner') {
    throw new OrchestrationError(
      'conflict',
      'The organization owner cannot be suspended. Transfer ownership in Sim first.'
    )
  }

  const [updated] = await tx
    .update(user)
    .set({ suspendedAt: new Date(), suspensionSource: params.source, updatedAt: new Date() })
    .where(and(eq(user.id, params.userId), isNull(user.suspendedAt)))
    .returning({ id: user.id })

  const sessions = await revokeUserSessionsTx(tx, { userId: params.userId })

  const stoppedRuns = await stopLiveRunsTx(tx, { userId: params.userId })
  return { suspended: Boolean(updated), sessionsRevoked: sessions.revoked, stoppedRuns }
}

/** Lifts a suspension, but only one raised by the same source. */
export async function unsuspendMemberTx(
  tx: DbOrTx,
  params: { userId: string; source: SuspensionSource }
): Promise<{ unsuspended: boolean }> {
  const [updated] = await tx
    .update(user)
    .set({ suspendedAt: null, suspensionSource: null, updatedAt: new Date() })
    .where(and(eq(user.id, params.userId), eq(user.suspensionSource, params.source)))
    .returning({ id: user.id })
  return { unsuspended: Boolean(updated) }
}

export type OrganizationMemberRole = 'admin' | 'member'

export type ChangeMemberRoleResult =
  | {
      changed: true
      from: string
      to: OrganizationMemberRole
      /** Runs a demotion stopped where it ended the member's derived workspace access. */
      stoppedRuns: StoppedRun[]
    }
  | { changed: false; role: string }

/**
 * Changes a member's organization role.
 *
 * Ownership is out of scope in both directions: the owner's role cannot be
 * lowered here, and no caller can raise someone to owner. Transferring ownership
 * moves billing and the last-owner guarantee with it, which is its own operation.
 */
export async function changeMemberRoleTx(
  tx: DbTransaction,
  params: {
    organizationId: string
    userId: string
    role: OrganizationMemberRole
    /**
     * Leaves the member's runs to a caller that changes more access in this transaction and
     * stops runs once that access is final; `stoppedRuns` is then empty.
     */
    deferRunStops?: boolean
  }
): Promise<ChangeMemberRoleResult> {
  await acquireOrganizationUserMutationLocks(tx, {
    userId: params.userId,
    organizationIds: [params.organizationId],
  })

  const [current] = await tx
    .select({ id: member.id, role: member.role, seatClass: member.seatClass })
    .from(member)
    .where(and(eq(member.organizationId, params.organizationId), eq(member.userId, params.userId)))
    .limit(1)

  if (!current) throw new OrchestrationError('not_found', 'Member not found')
  if (current.role === 'owner') {
    throw new OrchestrationError('conflict', 'The organization owner’s role cannot be changed')
  }
  if (current.role === params.role) return { changed: false, role: current.role }
  assertRoleFitsSeatClass(params.role, current.seatClass)

  await tx.update(member).set({ role: params.role }).where(eq(member.id, current.id))
  /** An organization admin holds derived access to every organization workspace; a demotion ends it. */
  const stoppedRuns =
    !params.deferRunStops && isOrgAdminRole(current.role) && !isOrgAdminRole(params.role)
      ? await stopRunsWithoutWorkspaceAccessTx(
          tx,
          params.userId,
          (
            await tx
              .select({ id: workspace.id })
              .from(workspace)
              .where(eq(workspace.organizationId, params.organizationId))
          ).map(({ id }) => id)
        )
      : []
  logger.info('Changed organization member role', {
    organizationId: params.organizationId,
    userId: params.userId,
    from: current.role,
    to: params.role,
  })
  return { changed: true, from: current.role, to: params.role, stoppedRuns }
}

export interface ChangeMemberSeatClassResult {
  changed: boolean
  /** Deliver these durable Stops only after the change commits. */
  stoppedRuns: StoppedRun[]
}

/**
 * Switches a member between a platform seat and Search-only. They stay a member throughout, with
 * their sessions, Search connections, and directory record.
 *
 * To `platform` takes a seat as a join does, or is refused as one. To `search` ends their access to
 * the organization's workspaces as leaving does, handing what they own there to the organization
 * owner and retiring their member workspace, and deletes nothing: the workspace comes back with a
 * platform seat. Either way their own plan is settled afterwards, since the organization covers
 * platform members only.
 *
 * The caller holds the locks of `withInvitationSafeOrganizationAccessMutation` for `search`, which
 * names `access`, and reconciles the organization's seats after commit.
 */
export async function changeMemberSeatClassTx(
  tx: DbTransaction,
  params: { organizationId: string; userId: string } & (
    | { seatClass: 'platform' }
    | { seatClass: 'search'; access: { workspaceIds: string[]; invitationIds: string[] } }
  )
): Promise<ChangeMemberSeatClassResult> {
  const { organizationId, userId, seatClass } = params
  await acquireOrganizationUserMutationLocks(tx, { userId, organizationIds: [organizationId] })
  /** Held against writers of workspace access, which take this row before they grant any. */
  const [current] = await tx
    .select({ id: member.id, role: member.role, seatClass: member.seatClass })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .for('update')
    .limit(1)
  if (!current) throw new OrchestrationError('not_found', 'Member not found')
  assertRoleFitsSeatClass(current.role, seatClass)
  if (current.seatClass === seatClass) {
    return { changed: false, stoppedRuns: [] }
  }

  if (params.seatClass === 'platform') await admitMemberToSeatTx(tx, { userId, organizationId })
  await tx.update(member).set({ seatClass }).where(eq(member.id, current.id))
  const stoppedRuns =
    params.seatClass === 'search'
      ? await endPlatformAccessTx(tx, { organizationId, userId, ...params.access })
      : []
  if (params.seatClass === 'platform') await queueDirectoryAccessTx(tx, { organizationId, userId })
  await enqueueOutboxEvent(tx, MEMBER_BILLING_RECONCILIATION_EVENT_TYPE, {
    userId,
    organizationId,
  })
  logger.info('Changed organization member seat class', {
    organizationId,
    userId,
    from: current.seatClass,
    to: seatClass,
  })
  return { changed: true, stoppedRuns }
}

/** Gives back what their directory groups map to, rather than leaving it for the next full pass. */
async function queueDirectoryAccessTx(
  tx: DbTransaction,
  { organizationId, userId }: { organizationId: string; userId: string }
): Promise<void> {
  const provisioned = await tx
    .select({ connectionId: scimUser.connectionId, scimUserId: scimUser.id })
    .from(scimUser)
    .innerJoin(scimConnection, eq(scimConnection.id, scimUser.connectionId))
    .where(and(eq(scimConnection.organizationId, organizationId), eq(scimUser.userId, userId)))
  for (const { connectionId, scimUserId } of provisioned) {
    await enqueueOutboxEvent(tx, SCIM_DEFERRED_PROJECTION_EVENT, {
      connectionId,
      organizationId,
      scimUserIds: [scimUserId],
    })
  }
}

/** What a new Search-only member loses: workspaces, what would add them to one, and Meetings. */
async function endPlatformAccessTx(
  tx: DbTransaction,
  {
    organizationId,
    userId,
    workspaceIds,
    invitationIds,
  }: { organizationId: string; userId: string; workspaceIds: string[]; invitationIds: string[] }
): Promise<StoppedRun[]> {
  const now = new Date()
  await endRecordingOnLeaving(tx, { organizationId, userId }, now)
  await endOrganizationWorkspaceAccessTx({
    tx,
    userId,
    organizationId,
    workspaceIds,
    membership: 'stays',
  })
  /** After the handoff, as removal orders them: deleting a workspace locks it before these. */
  if (invitationIds.length > 0) {
    await tx
      .update(invitation)
      .set({ status: 'cancelled', updatedAt: now })
      .where(
        and(
          inArray(invitation.id, invitationIds),
          eq(invitation.organizationId, organizationId),
          eq(invitation.status, 'pending')
        )
      )
  }
  if (workspaceIds.length > 0) {
    await cancelPendingAccessRequestsTx(tx, {
      organizationId,
      workspaceIds,
      requesterId: userId,
      reason: 'They became a Search-only member.',
    })
  }
  return [
    ...(await stopLiveRunsTx(tx, { userId, organizationId })),
    ...(await stopLiveRunsTx(tx, { userId, workspaceIds })),
  ]
}
