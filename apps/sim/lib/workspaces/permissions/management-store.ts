import { db } from '@sim/db'
import { member, permissions, user, workspace, workspaceEnvironment } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  isOrgAdminRole,
  ORG_ADMIN_ROLES,
  permissionSatisfies,
  type PermissionType as WorkspacePermission,
} from '@sim/platform-authz/workspace'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { resolvePayerOrganizationId } from '@/lib/billing/core/payer-organization'
import { ForbiddenOperationError } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { HttpError } from '@/lib/core/utils/http-error'
import { syncWorkspaceEnvCredentials } from '@/lib/credentials/environment'
import { isRetryableTransactionError, withTransactionRetry } from '@/lib/db/transaction'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import type { WorkspacePermissionUpdate } from '@/lib/workspaces/permissions/input'
import {
  getEffectiveWorkspacePermission,
  getWorkspaceWithOwner,
} from '@/lib/workspaces/permissions/utils'
import { WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'
import { closeSatisfiedMembershipRequestTx } from '@/ee/access-requests/lib/filing'
import {
  lockInvitationApprovalGroups,
  needsInvitationApproval,
  readInvitationApproval,
} from '@/ee/access-requests/lib/invitation-approval'
import { assertWorkspaceAccessNotScimManaged } from '@/ee/scim/lib/managed-membership'

const logger = createLogger('WorkspacesPermissionsAPI')

/**
 * A target's permission row no longer matched at write time — it was removed,
 * or replaced, by a concurrent writer. Thrown inside the transaction so the
 * whole batch rolls back instead of resurrecting a revoked collaborator or
 * writing a role decided against stale standing.
 *
 * `message` reaches the client verbatim via `withRouteHandler`, so it is worded
 * for the person who clicked.
 */
class StaleWorkspaceMembershipError extends HttpError {
  readonly statusCode = 409
  readonly userId: string

  constructor(userId: string) {
    super("This member's access just changed. Refresh and try again.")
    this.name = 'StaleWorkspaceMembershipError'
    this.userId = userId
  }
}

/**
 * The caller's own workspace admin standing was revoked while the request was in
 * flight. Authority is checked before the body is parsed, several reads ahead of
 * the write, so it is re-read under lock inside the transaction — otherwise a
 * just-demoted admin's in-flight batch still commits.
 */
class WorkspaceAdminRevokedError extends HttpError {
  readonly statusCode = 409

  constructor() {
    super('Your workspace permissions changed. Refresh and try again.')
    this.name = 'WorkspaceAdminRevokedError'
  }
}

/**
 * The workspace moved under the request — ownership transferred, the billed
 * account changed, or it joined/left an organization — so a guard that passed
 * on the pre-flight read no longer holds against the locked row.
 */
class WorkspaceContextChangedError extends HttpError {
  readonly statusCode = 409

  constructor() {
    super('This workspace just changed. Refresh and try again.')
    this.name = 'WorkspaceContextChangedError'
  }
}

/**
 * Another writer held the rows for longer than every attempt allowed. Distinct
 * from the conflicts above: nothing about the request is wrong and the state is
 * unchanged, so the answer is to retry rather than to reload — and it must not
 * reach the client as a generic server error, which is what bounding the lock
 * wait would otherwise have produced.
 */
export class WorkspaceBusyError extends HttpError {
  readonly statusCode = 409

  constructor() {
    super('This workspace is busy right now. Try again in a moment.')
    this.name = 'WorkspaceBusyError'
  }
}

/**
 * A target whose membership the organization's directory owns; the guard's own
 * wording names the remedy. The coded refusal stays its `cause` so surfaces that
 * publish `details.code` can still name it.
 */
class DirectoryManagedMemberError extends HttpError {
  readonly statusCode = 403

  constructor(cause: ForbiddenOperationError) {
    super(cause.message, { cause })
    this.name = 'DirectoryManagedMemberError'
  }
}

/**
 * Bounds the wait on every lock a permission write takes so a stuck holder fails
 * fast (SQLSTATE 55P03) instead of parking a pooled connection indefinitely.
 *
 * Kept short because `withTransactionRetry` retries that timeout: the connection
 * is released between attempts, so three bounded waits contend better than one
 * long one and never pin a pool slot for more than this.
 */
const PERMISSIONS_LOCK_TIMEOUT_MS = 3000

/**
 * Applies the workspace access writers' lock bound to `tx`, for a writer running in a transaction
 * someone else opened. Advisory-lock helpers set their own bound, so call it after taking them.
 */
export async function boundWorkspacePermissionLockWaits(tx: DbTransaction): Promise<void> {
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${PERMISSIONS_LOCK_TIMEOUT_MS}ms`}, true)`
  )
}

/**
 * The transaction every workspace access writer runs in: lock waits bounded from
 * its first statement, retried when the database asks, and contention that
 * outlives every attempt answered as {@link WorkspaceBusyError} rather than a
 * driver error that would render as "Internal server error".
 */
export async function withWorkspacePermissionTransaction<T>(
  workspaceId: string,
  fn: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  try {
    return await withTransactionRetry(async (tx) => {
      await boundWorkspacePermissionLockWaits(tx)
      return fn(tx)
    })
  } catch (error) {
    if (!isRetryableTransactionError(error)) throw error
    logger.warn('Workspace access change exhausted retries under contention', {
      workspaceId,
      code: getPostgresErrorCode(error),
    })
    throw new WorkspaceBusyError()
  }
}

/**
 * Refuses taking Admin from `userIds` when no other explicit Admin would remain.
 * Organization admins' derived access does not count: it leaves with their
 * organization role, and a workspace must keep an admin of its own. Every writer
 * of workspace access calls it under the workspace row lock, so two concurrent
 * demotions cannot each see the other as the remaining admin.
 */
export async function assertAnotherExplicitWorkspaceAdmin(
  executor: DbOrTx,
  workspaceId: string,
  userIds: readonly string[]
): Promise<void> {
  const [other] = await executor
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        eq(permissions.permissionType, 'admin'),
        notInArray(permissions.userId, [...userIds])
      )
    )
    .limit(1)
  if (!other) {
    throw new OrchestrationError('validation', 'Cannot remove the last admin from a workspace')
  }
}

/** Organization owners/admins among `userIds`, empty for a personal workspace. */
async function loadOrgAdminTargets(
  executor: DbOrTx,
  organizationId: string | null,
  userIds: string[]
): Promise<Set<string>> {
  if (!organizationId) return new Set()
  const rows = await executor
    .select({ userId: member.userId })
    .from(member)
    .where(
      and(
        eq(member.organizationId, organizationId),
        inArray(member.userId, userIds),
        inArray(member.role, [...ORG_ADMIN_ROLES])
      )
    )
  return new Set(rows.map((row) => row.userId))
}

/**
 * Roles that are inherited rather than granted, and so cannot be edited here.
 *
 * Every input is workspace state that another request can change underneath
 * this one, so this runs twice: once on the pre-flight read to answer with the
 * specific reason, and once inside the transaction against the locked row. One
 * function so the two evaluations cannot drift.
 */
export function findInheritedRoleViolation(
  updates: readonly { userId: string; permissions: WorkspacePermission }[],
  state: {
    ownerId: string
    billedAccountUserId: string | null
    orgAdminUserIds: ReadonlySet<string>
  }
): string | null {
  if (updates.some((update) => state.orgAdminUserIds.has(update.userId))) {
    return 'Organization admins are workspace admins and their role cannot be changed'
  }
  if (updates.some((update) => update.userId === state.ownerId && update.permissions !== 'admin')) {
    return 'The workspace owner must retain admin permissions'
  }
  const billedAccountUserId = state.billedAccountUserId
  if (
    billedAccountUserId &&
    updates.some(
      (update) => update.userId === billedAccountUserId && update.permissions !== 'admin'
    )
  ) {
    return 'Workspace billing account must retain admin permissions'
  }
  return null
}

export class WorkspacePermissionError extends HttpError {
  constructor(
    readonly statusCode: number,
    message: string
  ) {
    super(message)
    this.name = 'WorkspacePermissionError'
  }
}

/** Updates existing grants atomically and returns the authoritative transitions. */
export async function updateWorkspacePermissionRecords(
  workspaceId: string,
  actorId: string,
  updates: WorkspacePermissionUpdate[]
) {
  const workspaceRow = await db
    .select({
      ownerId: workspace.ownerId,
      billedAccountUserId: workspace.billedAccountUserId,
      organizationId: workspace.organizationId,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)

  if (!workspaceRow.length) {
    throw new WorkspacePermissionError(404, 'Workspace not found')
  }

  const ownerId = workspaceRow[0].ownerId
  const billedAccountUserId = workspaceRow[0].billedAccountUserId
  const organizationId = workspaceRow[0].organizationId

  const targetUserIds = updates.map((update) => update.userId)

  /**
   * Current standing and display name for the targets. Scoped to the targets:
   * nothing downstream reads a non-target row, and an unscoped read
   * materializes every member of the workspace on a single-role change.
   */
  const existingPerms = await db
    .select({
      userId: permissions.userId,
      email: user.email,
    })
    .from(permissions)
    .innerJoin(user, eq(permissions.userId, user.id))
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        inArray(permissions.userId, targetUserIds)
      )
    )

  const emailByUserId = new Map(existingPerms.map((row) => [row.userId, row.email]))

  /** Only a team organization's admins inherit workspace admin; a personal organization's owner does not. */
  const inheritedAdminOrganizationId = await resolvePayerOrganizationId(db, organizationId)
  const orgAdminUserIds = await loadOrgAdminTargets(db, inheritedAdminOrganizationId, targetUserIds)

  /**
   * Membership is checked before anything else about the target, so the
   * inherited-role answers below only ever describe someone the caller can
   * already see in the members list. Checking them first made this an oracle:
   * it would tell any caller whether an arbitrary userId was the workspace's
   * billing account.
   *
   * "Member" therefore means what the members list means — an explicit row OR
   * a derived organization admin. Organization admins hold no permission row,
   * so testing rows alone would answer "not a member" about someone the caller
   * is looking at, instead of explaining why their role is fixed.
   *
   * This endpoint only *changes* standing, never grants it. Adding a
   * collaborator belongs to the invitation flow, which owns the gates this
   * route cannot apply — the external-collaborator paid-plan requirement,
   * seat provisioning, and the invitee's acceptance.
   */
  const nonMemberUserIds = targetUserIds.filter(
    (userId) => !emailByUserId.has(userId) && !orgAdminUserIds.has(userId)
  )
  if (nonMemberUserIds.length > 0) {
    logger.warn('Rejected permission update for non-members', {
      workspaceId,
      nonMemberCount: nonMemberUserIds.length,
    })
    throw new WorkspacePermissionError(
      400,
      'Only existing workspace members can have their permissions updated'
    )
  }

  if (updates.some((update) => update.userId === actorId && update.permissions !== 'admin')) {
    throw new WorkspacePermissionError(400, 'Cannot remove your own admin permissions')
  }

  const preflightViolation = findInheritedRoleViolation(updates, {
    ownerId,
    billedAccountUserId,
    orgAdminUserIds,
  })
  if (preflightViolation) {
    throw new WorkspacePermissionError(400, preflightViolation)
  }

  /**
   * Retried on contention: the ordered locks below close this route against
   * itself, but member removal takes the billed account before the departing
   * user, so a cross-path cycle remains — and the bounded lock wait turns a
   * slow competing writer into an abort of its own. Both are the database
   * asking for a retry, and answering either with a 500 would surface as
   * "Internal server error" for a click that would have worked.
   */
  const { previousRoles, changedUserIds } = await withWorkspacePermissionTransaction(
    workspaceId,
    async (tx) => {
      /**
       * The workspace's invitation key first, as every writer holding the workspace membership
       * locks takes it: resolving a membership request locks the request before these rows, and
       * closing a request this change answers would otherwise lock them the other way round.
       */
      await acquireInvitationMutationLocks(tx, { invitationIds: [], workspaceIds: [workspaceId] })
      await boundWorkspacePermissionLockWaits(tx)
      /**
       * An inherited org-admin grant lives in `member`, not `permissions`, so it
       * is fenced separately — and first, so every invocation of this route takes
       * the tables in the same order. Same order as
       * `validateLockedWorkspaceInvitationContext`: member, workspace, permissions.
       */
      const lockUserIds = [...new Set([actorId, ...targetUserIds])]

      /**
       * The caller's inherited authority and the targets' inherited-admin standing
       * both live here, so both are locked — in one ordered statement, so `member`
       * has a total acquisition order for the same reason `permissions` does
       * below. Locking only the caller left a target's promotion to organization
       * admin able to land between the guard and the write.
       */
      let orgAdminUserIds: ReadonlySet<string> = new Set()
      if (inheritedAdminOrganizationId) {
        const lockedMembers = await tx
          .select({ userId: member.userId, role: member.role })
          .from(member)
          .where(
            and(
              eq(member.organizationId, inheritedAdminOrganizationId),
              inArray(member.userId, lockUserIds)
            )
          )
          .orderBy(member.userId)
          .for('update')
        orgAdminUserIds = new Set(
          lockedMembers.filter((row) => isOrgAdminRole(row.role)).map((row) => row.userId)
        )
        /**
         * A role the directory sets through one of the member's mapped groups is
         * refused here for the same reason an invitation is: the next sync would
         * revert it.
         */
        for (const userId of targetUserIds) {
          await assertWorkspaceAccessNotScimManaged({
            organizationId: inheritedAdminOrganizationId,
            userId,
            workspaceIds: [workspaceId],
            executor: tx,
          })
        }
      }

      /**
       * `ownerId`, `billedAccountUserId`, and `organizationId` were read
       * unlocked, and a workspace admin can move all three from other endpoints
       * — ownership transfers when the owner is removed, and the billed account
       * is directly settable. Re-reading them under lock is what stops a batch
       * vetted against the old row from demoting whoever those columns point at
       * now, which would strand a workspace owner on `read` with no way back.
       */
      const lockedWorkspace = await getWorkspaceWithOwner(workspaceId, {
        executor: tx,
        forUpdate: true,
      })
      if (!lockedWorkspace || lockedWorkspace.organizationId !== organizationId) {
        throw new WorkspaceContextChangedError()
      }
      /** A retired workspace is read-only: access can still be taken away, not changed. */
      const [lifecycle] = await tx
        .select({ retiredAt: workspace.retiredAt })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
        .limit(1)
      if (lifecycle?.retiredAt) {
        throw new ForbiddenOperationError('WORKSPACE_RETIRED', WORKSPACE_RETIRED_MESSAGE)
      }

      const lockedViolation = findInheritedRoleViolation(updates, {
        ownerId: lockedWorkspace.ownerId,
        billedAccountUserId: lockedWorkspace.billedAccountUserId,
        orgAdminUserIds,
      })
      if (lockedViolation) {
        logger.warn('Permission update raced a workspace change', {
          workspaceId,
          reason: lockedViolation,
        })
        throw new WorkspaceContextChangedError()
      }

      /**
       * One ordered lock over the caller's row and every target's, which is what
       * makes the batch deadlock-free against another invocation of this route:
       * `ORDER BY` sits below `FOR UPDATE`, so Postgres acquires the row locks in
       * userId order no matter what order the request listed them in. Including
       * the caller matters — two admins editing each other would otherwise take
       * self-then-target in opposite orders and deadlock.
       *
       * It does not order against other writers of these rows (member removal
       * takes the billed account before the departing user), so it closes this
       * route against itself rather than closing the table globally.
       */
      const lockedRows = await tx
        .select({ userId: permissions.userId, permissionType: permissions.permissionType })
        .from(permissions)
        .where(
          and(
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, workspaceId),
            inArray(permissions.userId, lockUserIds)
          )
        )
        .orderBy(permissions.userId)
        .for('update')

      const lockedByUserId = new Map(lockedRows.map((row) => [row.userId, row.permissionType]))

      /**
       * Re-establish the caller's authority now that it cannot change again.
       * `hasWorkspaceAdminAccess` ran before the body was parsed and several
       * reads ago, so without this a batch from an admin demoted mid-request
       * still commits.
       */
      const callerPermission = await getEffectiveWorkspacePermission(
        actorId,
        { id: workspaceId, organizationId },
        tx
      )
      if (callerPermission !== 'admin') {
        logger.warn('Permission update raced revocation of the caller', {
          workspaceId,
          actorId: actorId,
        })
        throw new WorkspaceAdminRevokedError()
      }

      /**
       * The membership check above ran unlocked; this is the authoritative one.
       * A target missing here was removed in between, so the batch rolls back
       * rather than reviving it.
       */
      const removedUserId = targetUserIds.find((userId) => !lockedByUserId.has(userId))
      if (removedUserId !== undefined) {
        logger.warn('Permission update raced a concurrent membership change', {
          workspaceId,
          userId: removedUserId,
        })
        throw new StaleWorkspaceMembershipError(removedUserId)
      }

      /**
       * Raising a member is adding access, so where the caller's group requires invitation
       * approval it takes an organization admin, as an invitation would. Their organization role
       * is locked above; lowering stays theirs to do.
       */
      const raisesAccess = updates.some(
        (update) =>
          !permissionSatisfies(lockedByUserId.get(update.userId) ?? null, update.permissions)
      )
      /** Holds the caller's approval until commit; taken after the rows, as invitation writes do. */
      await lockInvitationApprovalGroups(tx, [workspaceId])
      await boundWorkspacePermissionLockWaits(tx)
      if (
        raisesAccess &&
        needsInvitationApproval(
          await readInvitationApproval(actorId, workspaceId, { executor: tx })
        )
      ) {
        throw new WorkspacePermissionError(
          403,
          "Your permission group needs an organization admin to approve raising a member's access. Invite them again with the new permission to send a request."
        )
      }

      const demotedAdminIds = updates
        .filter(
          (update) =>
            update.permissions !== 'admin' && lockedByUserId.get(update.userId) === 'admin'
        )
        .map((update) => update.userId)
      /** Judged on the batch's end state: a target promoted to Admin in it keeps the workspace an admin. */
      const promotesAdmin = updates.some((update) => update.permissions === 'admin')
      if (demotedAdminIds.length > 0 && !promotesAdmin) {
        await assertAnotherExplicitWorkspaceAdmin(tx, workspaceId, demotedAdminIds)
      }

      /**
       * Entries that ask for the role the member already holds are dropped
       * rather than rewritten. Writing them would bump `updatedAt` and emit a
       * `MEMBER_ROLE_CHANGED` audit entry reading "from admin to admin" — noise
       * in the trail, and a false positive for anything watching `updatedAt` to
       * detect real changes.
       *
       * Targets sharing a role then share a statement, so the batch costs one
       * write per distinct role — at most three — instead of one per member.
       * Every row is already locked, so the order the groups run in has no
       * bearing on lock acquisition. Relies on the contract rejecting a repeated
       * `userId`: without that a user could land in two groups and their final
       * role would depend on which group ran last.
       */
      const changedUpdates = updates.filter(
        (update) => lockedByUserId.get(update.userId) !== update.permissions
      )
      const userIdsByPermission = new Map<WorkspacePermission, string[]>()
      for (const update of changedUpdates) {
        const group = userIdsByPermission.get(update.permissions)
        if (group) group.push(update.userId)
        else userIdsByPermission.set(update.permissions, [update.userId])
      }

      /**
       * One timestamp for the batch: it commits atomically, so the rows should
       * not disagree about when they changed.
       */
      const updatedAt = new Date()
      for (const [permission, userIds] of userIdsByPermission) {
        await tx
          .update(permissions)
          .set({ permissionType: permission, updatedAt })
          .where(
            and(
              eq(permissions.entityType, 'workspace'),
              eq(permissions.entityId, workspaceId),
              inArray(permissions.userId, userIds)
            )
          )
      }

      if (organizationId) {
        for (const update of changedUpdates) {
          await closeSatisfiedMembershipRequestTx(tx, {
            organizationId,
            workspaceId,
            userId: update.userId,
            permission: update.permissions,
          })
        }
      }

      return {
        previousRoles: lockedByUserId,
        changedUserIds: new Set(changedUpdates.map((update) => update.userId)),
      }
    }
  ).catch((error) => {
    if (error instanceof ForbiddenOperationError && error.detailCode === 'SCIM_MANAGED_MEMBERSHIP')
      throw new DirectoryManagedMemberError(error)
    throw error
  })

  return updates
    .filter((update) => changedUserIds.has(update.userId))
    .map((update) => ({
      targetUserId: update.userId,
      targetEmail: emailByUserId.get(update.userId),
      previousRole: previousRoles.get(update.userId) ?? null,
      newRole: update.permissions,
    }))
}

/** Reconciles credential memberships after the audited permission commit. */
export async function reconcileWorkspacePermissionCredentials(
  workspaceId: string,
  actingUserId: string | null
) {
  /**
   * Credential membership follows workspace access, but it cannot join the
   * transaction above and the role change is already committed. A failure
   * anywhere past the commit is therefore a reconciliation task, not a reason
   * to answer 500 — that would misreport the committed change and invite a
   * retry that changes nothing. The read that feeds the sync is inside the
   * guard for the same reason.
   */
  try {
    const [wsEnvRow] = await db
      .select({ variables: workspaceEnvironment.variables })
      .from(workspaceEnvironment)
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
      .limit(1)
    const wsEnvKeys = Object.keys((wsEnvRow?.variables as Record<string, string>) || {})
    if (wsEnvKeys.length > 0) {
      await syncWorkspaceEnvCredentials({
        workspaceId,
        envKeys: wsEnvKeys,
        actingUserId,
      })
    }
  } catch (error) {
    logger.error('Workspace env credential membership needs reconciliation', {
      workspaceId,
      error,
    })
  }
}
