import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  foldedEmail,
  invitation,
  invitationWorkspaceGrant,
  member,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole, type PermissionType } from '@sim/platform-authz/workspace'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import type { V2RequestContext } from '@/lib/api/contracts/v2/request-context'
import { acquireOrganizationUserMutationLocks } from '@/lib/billing/organizations/membership'
import {
  recordUseCaseAuditTx,
  type UseCaseAuditSource,
} from '@/lib/core/application/authorized-workspace-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isRetryableTransactionError, withTransactionRetry } from '@/lib/db/transaction'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { revokeInvitationWorkspaceGrantTx } from '@/lib/invitations/core'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import {
  findInheritedRoleViolation,
  PERMISSIONS_LOCK_TIMEOUT_MS,
  reconcileWorkspacePermissionCredentials,
  WorkspaceBusyError,
} from '@/lib/workspaces/permissions/management-store'
import type { WorkspaceMemberRow } from '@/lib/workspaces/public-queries'
import { WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'
import { assertWorkspaceAccessNotScimManaged } from '@/ee/scim/lib/managed-membership'

const logger = createLogger('WorkspaceMembershipStore')

/**
 * Who is setting the access. Both act with the organization's authority over its
 * workspaces; an administrator's standing is re-read under lock, since it can be
 * revoked between authorization and the write, while an organization key's
 * authority is the key itself.
 */
export type WorkspaceMembershipAuthority =
  | { kind: 'organization'; organizationId: string }
  | { kind: 'organization_admin'; organizationId: string; userId: string }

/** Proof that {@link acquireWorkspaceMembershipLocks} ran in this transaction. */
export interface WorkspaceMembershipLocks {
  readonly workspaceId: string
  readonly userId: string
  readonly invitationIds: readonly string[]
}

export interface SetWorkspaceMembershipInput {
  workspaceId: string
  userId: string
  role: PermissionType
  authority: WorkspaceMembershipAuthority
  /** Who the audit record names, and under which operation. */
  audit: Omit<UseCaseAuditSource, 'workspaceId' | 'organizationId'>
  /** The caller's account of the change, recorded with the audit; never interpreted. */
  requestContext?: V2RequestContext | null
}

export interface SetWorkspaceMembershipResult {
  outcome: 'added' | 'changed' | 'unchanged'
  previousRole: PermissionType | null
  role: PermissionType
  /** The member as the workspace roster shows them, read in the same transaction. */
  member: WorkspaceMemberRow
}

/**
 * A pending invitation granting this workspace to the target appeared after the
 * invitation locks were chosen. Nothing was written; retry the transaction.
 */
class WorkspaceMembershipInvitationsChangedError extends Error {
  constructor() {
    super('Pending invitations changed while workspace access was being set')
    this.name = 'WorkspaceMembershipInvitationsChangedError'
  }
}

/** Pending invitations that would grant `email` this workspace. */
async function readPendingWorkspaceInvitationIds(
  executor: DbOrTx,
  workspaceId: string,
  email: string | undefined
): Promise<string[]> {
  if (!email) return []
  const rows = await executor
    .select({ invitationId: invitation.id })
    .from(invitation)
    .innerJoin(invitationWorkspaceGrant, eq(invitationWorkspaceGrant.invitationId, invitation.id))
    .where(
      and(
        eq(foldedEmail(invitation.email), normalizeEmail(email)),
        eq(invitation.status, 'pending'),
        eq(invitationWorkspaceGrant.workspaceId, workspaceId)
      )
    )
  return [...new Set(rows.map((row) => row.invitationId))].sort()
}

async function readUserEmail(executor: DbOrTx, userId: string): Promise<string | undefined> {
  const [row] = await executor
    .select({ email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  return row?.email
}

/**
 * Takes the advisory locks {@link setWorkspaceMembershipTx} requires, in the
 * platform's order (the one invitation acceptance, workspace moves and member
 * removal use): invitation mutation (the target's pending invitations on this
 * workspace, then the workspace's invitation key) → organization mutation →
 * user billing identity → organization membership.
 *
 * Call it before any other advisory lock in the transaction. Advisory locks are
 * re-entrant, so holding one of these already is harmless, but taking an
 * invitation lock after an organization lock inverts the order acceptance
 * uses. The permission-group lock is a leaf and may be taken after this.
 *
 * Throws {@link WorkspaceMembershipInvitationsChangedError} when an invitation
 * appeared between choosing and taking the locks; retry the transaction.
 */
export async function acquireWorkspaceMembershipLocks(
  tx: DbTransaction,
  params: { workspaceId: string; organizationId: string; userId: string }
): Promise<WorkspaceMembershipLocks> {
  const email = await readUserEmail(tx, params.userId)
  const candidates = await readPendingWorkspaceInvitationIds(tx, params.workspaceId, email)
  await acquireInvitationMutationLocks(tx, {
    invitationIds: candidates,
    workspaceIds: [params.workspaceId],
  })
  await acquireOrganizationUserMutationLocks(tx, {
    userId: params.userId,
    organizationIds: [params.organizationId],
  })
  /** Creating an invitation takes the workspace's key, so the set can no longer grow. */
  const current = await readPendingWorkspaceInvitationIds(tx, params.workspaceId, email)
  const locked = new Set(candidates)
  if (current.some((id) => !locked.has(id))) throw new WorkspaceMembershipInvitationsChangedError()
  return { workspaceId: params.workspaceId, userId: params.userId, invitationIds: current }
}

/**
 * Refuses taking Admin from `userId` when no other explicit Admin would remain.
 * Organization admins' derived access does not count: it leaves with their
 * organization role, and a workspace must keep an admin of its own.
 */
export async function assertAnotherExplicitWorkspaceAdmin(
  executor: DbOrTx,
  workspaceId: string,
  userId: string,
  message: string
): Promise<void> {
  const [other] = await executor
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        eq(permissions.permissionType, 'admin'),
        ne(permissions.userId, userId)
      )
    )
    .limit(1)
  if (!other) throw new OrchestrationError('validation', message)
}

/**
 * Sets a member of the workspace's organization to exactly `role` in the
 * workspace: grants access they lack, changes a role they hold, and changes
 * nothing when they already hold it. Sends no email. A grant revokes this
 * workspace from their pending invitations, which would otherwise grant it again
 * on acceptance.
 *
 * Runs inside the caller's transaction and opens none, so a caller can make the
 * change part of a larger one; the audit record is written in the same
 * transaction. The caller must already hold the locks from
 * {@link acquireWorkspaceMembershipLocks} for this workspace and user. Row locks
 * follow the order the role editor uses: `member`, then `workspace`, then
 * `permissions`. After commit, call `reconcileWorkspacePermissionCredentials`
 * with the workspace and target unless the outcome is `unchanged`.
 *
 * Refuses, writing nothing: a workspace that is missing, archived, or now in
 * another organization (`not_found`); a retired one (`WORKSPACE_RETIRED`); a
 * member workspace (`conflict`); a target outside the organization, including
 * an unknown id (`not_found`); an organization admin, whose access is derived,
 * and the owner or billing account below Admin (`validation`); access a locked
 * directory mapping owns (`SCIM_MANAGED_MEMBERSHIP`); and taking Admin from the
 * last explicit Admin (`validation`).
 */
export async function setWorkspaceMembershipTx(
  tx: DbTransaction,
  locks: WorkspaceMembershipLocks,
  input: SetWorkspaceMembershipInput
): Promise<SetWorkspaceMembershipResult> {
  if (locks.workspaceId !== input.workspaceId || locks.userId !== input.userId) {
    throw new Error('Workspace membership locks were taken for a different workspace or user')
  }
  const { workspaceId, userId, role, authority } = input
  const organizationId = authority.organizationId

  const lockUserIds = [
    ...new Set(authority.kind === 'organization_admin' ? [authority.userId, userId] : [userId]),
  ]
  const memberRoles = new Map(
    (
      await tx
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), inArray(member.userId, lockUserIds)))
        .orderBy(member.userId)
        .for('update')
    ).map((row) => [row.userId, row.role])
  )

  const [workspaceRow] = await tx
    .select({
      organizationId: workspace.organizationId,
      ownerId: workspace.ownerId,
      billedAccountUserId: workspace.billedAccountUserId,
      memberUserId: workspace.memberUserId,
      retiredAt: workspace.retiredAt,
      archivedAt: workspace.archivedAt,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for('update')
    .limit(1)
  if (!workspaceRow || workspaceRow.archivedAt || workspaceRow.organizationId !== organizationId) {
    throw new OrchestrationError('not_found', 'Workspace not found')
  }
  if (workspaceRow.retiredAt) {
    throw new ForbiddenOperationError('WORKSPACE_RETIRED', WORKSPACE_RETIRED_MESSAGE)
  }
  if (
    authority.kind === 'organization_admin' &&
    !isOrgAdminRole(memberRoles.get(authority.userId))
  ) {
    throw new OrganizationAdminRequiredError()
  }
  if (workspaceRow.memberUserId) {
    throw new OrchestrationError(
      'conflict',
      "A member workspace's access belongs to its member and cannot be set here"
    )
  }

  const targetRole = memberRoles.get(userId)
  if (!targetRole) {
    throw new OrchestrationError('not_found', 'User is not a member of this organization')
  }
  const inheritedViolation = findInheritedRoleViolation([{ userId, permissions: role }], {
    ownerId: workspaceRow.ownerId,
    billedAccountUserId: workspaceRow.billedAccountUserId,
    orgAdminUserIds: new Set(isOrgAdminRole(targetRole) ? [userId] : []),
  })
  if (inheritedViolation) throw new OrchestrationError('validation', inheritedViolation)

  await assertWorkspaceAccessNotScimManaged({
    organizationId,
    userId,
    workspaceIds: [workspaceId],
    executor: tx,
  })

  const [existing] = await tx
    .select({
      id: permissions.id,
      permissionType: permissions.permissionType,
      createdAt: permissions.createdAt,
    })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        eq(permissions.userId, userId)
      )
    )
    .for('update')
    .limit(1)
  const previousRole = existing?.permissionType ?? null

  if (previousRole === 'admin' && role !== 'admin') {
    await assertAnotherExplicitWorkspaceAdmin(
      tx,
      workspaceId,
      userId,
      'Cannot remove the last admin from a workspace'
    )
  }

  const now = new Date()
  let joinedAt = existing?.createdAt ?? now
  let outcome: SetWorkspaceMembershipResult['outcome'] = 'unchanged'
  if (!existing) {
    const inserted = await tx
      .insert(permissions)
      .values({
        id: generateId(),
        entityType: 'workspace',
        entityId: workspaceId,
        userId,
        permissionType: role,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: permissions.id })
    /** A writer outside these locks granted access first; nothing here is decided against it. */
    if (inserted.length === 0) {
      throw new OrchestrationError('conflict', "This member's access just changed. Try again.")
    }
    joinedAt = now
    outcome = 'added'
  } else if (previousRole !== role) {
    await tx
      .update(permissions)
      .set({ permissionType: role, updatedAt: now })
      .where(eq(permissions.id, existing.id))
    outcome = 'changed'
  }

  for (const invitationId of locks.invitationIds) {
    await revokeInvitationWorkspaceGrantTx(tx, { invitationId, workspaceId })
  }

  const [target] = await tx
    .select({ email: user.email, name: user.name, image: user.image })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  if (!target)
    throw new OrchestrationError('not_found', 'User is not a member of this organization')

  if (outcome !== 'unchanged') {
    await recordUseCaseAuditTx(
      tx,
      { ...input.audit, workspaceId, organizationId },
      {
        action: outcome === 'added' ? AuditAction.MEMBER_ADDED : AuditAction.MEMBER_ROLE_CHANGED,
        resourceType: AuditResourceType.WORKSPACE,
        resourceId: workspaceId,
        resourceName: target.email,
        description:
          outcome === 'added'
            ? `Added organization member ${target.email} as ${role}`
            : `Changed permissions for ${target.email} from ${previousRole} to ${role}`,
        metadata: {
          targetUserId: userId,
          targetEmail: target.email,
          previousRole,
          newRole: role,
          outcome,
          requestContext: input.requestContext ?? null,
        },
      }
    )
  }

  return {
    outcome,
    previousRole,
    role,
    member: {
      userId,
      email: target.email,
      name: target.name,
      image: target.image,
      role,
      /** The target belongs to the workspace's organization. */
      isExternal: false,
      joinedAt,
    },
  }
}

const MEMBERSHIP_LOCK_ATTEMPTS = 5

/**
 * {@link setWorkspaceMembershipTx} in a transaction of its own, for a caller with
 * nothing else to commit alongside it. Contention the database asks to retry is
 * retried; contention that outlives every attempt is {@link WorkspaceBusyError}.
 */
export async function setWorkspaceMembership(
  input: SetWorkspaceMembershipInput
): Promise<SetWorkspaceMembershipResult> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const result = await withTransactionRetry(async (tx) => {
        const locks = await acquireWorkspaceMembershipLocks(tx, {
          workspaceId: input.workspaceId,
          organizationId: input.authority.organizationId,
          userId: input.userId,
        })
        await tx.execute(
          sql`select set_config('lock_timeout', ${`${PERMISSIONS_LOCK_TIMEOUT_MS}ms`}, true)`
        )
        return setWorkspaceMembershipTx(tx, locks, input)
      })
      if (result.outcome !== 'unchanged') {
        await reconcileWorkspacePermissionCredentials(input.workspaceId, input.userId)
      }
      return result
    } catch (error) {
      if (
        error instanceof WorkspaceMembershipInvitationsChangedError &&
        attempt < MEMBERSHIP_LOCK_ATTEMPTS
      ) {
        continue
      }
      if (
        isRetryableTransactionError(error) ||
        error instanceof WorkspaceMembershipInvitationsChangedError
      ) {
        logger.warn('Setting workspace access exhausted retries under contention', {
          workspaceId: input.workspaceId,
          code: getPostgresErrorCode(error),
        })
        throw new WorkspaceBusyError()
      }
      throw error
    }
  }
}
