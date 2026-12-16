import { AuditAction, type AuditLogParams, AuditResourceType, recordAuditOnce } from '@sim/audit'
import {
  foldedEmail,
  invitation,
  invitationWorkspaceGrant,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import {
  isOrgAdminRole,
  type PermissionType,
  permissionSatisfies,
} from '@sim/platform-authz/workspace'
import { generateId, generateShortId } from '@sim/utils/id'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import type { V2RequestContext } from '@/lib/api/contracts/v2/request-context'
import { payerOrganizationIdSql } from '@/lib/billing/core/payer-organization'
import { acquireOrganizationUserMutationLocks } from '@/lib/billing/organizations/membership'
import {
  recordUseCaseAuditTx,
  type UseCaseAuditSource,
} from '@/lib/core/application/authorized-workspace-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { TransactionRetryRequestedError } from '@/lib/db/transaction'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  DIRECT_GRANT_EMAIL_EVENT_TYPE,
  type DirectGrantEmailPayload,
} from '@/lib/invitations/direct-grant-event'
import { revokeInvitationWorkspaceGrantTx } from '@/lib/invitations/grant-revocation'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import { lockOrganizationMemberRows } from '@/lib/organizations/members/locks'
import {
  assertAnotherExplicitWorkspaceAdmin,
  findInheritedRoleViolation,
  reconcileWorkspacePermissionCredentials,
  withWorkspacePermissionTransaction,
} from '@/lib/workspaces/permissions/management-store'
import type { WorkspaceMemberRow } from '@/lib/workspaces/public-queries'
import { WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'
import { closeSatisfiedMembershipRequestTx } from '@/ee/access-requests/lib/filing'
import { assertWorkspaceAccessNotScimManaged } from '@/ee/scim/lib/managed-membership'

/** Proof that {@link acquireWorkspaceMembershipLocks} ran in this transaction. */
export interface WorkspaceMembershipLocks {
  readonly workspaceId: string
  readonly userId: string
  readonly invitationIds: readonly string[]
  /** The target as the roster shows them, or `null` for an unknown user. */
  readonly target: { email: string; name: string; image: string | null } | null
}

/**
 * Who the audit record names: an application operation's caller, or, for an invitation, the
 * actor it names directly. `idempotencyKey` records the entry once for a durable caller.
 */
export type WorkspaceMembershipAuditSource =
  | Omit<UseCaseAuditSource, 'workspaceId' | 'organizationId'>
  | {
      actor: { id: string | null; name: string; email?: string | null }
      metadata?: Record<string, unknown>
      idempotencyKey?: string
      request?: OrchestrationRequestContext
    }

export interface SetWorkspaceMembershipInput {
  workspaceId: string
  /** The organization that owns the workspace, as authorization saw it. */
  organizationId: string
  userId: string
  role: PermissionType
  /**
   * `set`: an organization owner or admin, or the organization's key, sets exactly `role` in one
   * of the organization's shared workspaces. `raise`: a workspace admin adds the person at `role`
   * or raises them to it and never lowers access; invitations add people this way, to member
   * workspaces too. The actor's standing is checked under lock either way.
   */
  mode: 'set' | 'raise'
  actor: AccessRequestActor
  /** Who the audit record names, and under which operation. */
  audit: WorkspaceMembershipAuditSource
  /** The caller's account of the change, recorded with the audit; never interpreted. */
  requestContext?: V2RequestContext | null
  /** Emails the person that `inviterName` added them, when this adds them. */
  notify?: { inviterName: string; workspaceName: string; sourceOperationId?: string }
  /** The caller's own admission, rechecked once the actor and workspace are locked. */
  validateLocked?: (tx: DbTransaction) => Promise<void>
  /** The membership request this change fulfils, which its resolution decides itself. */
  fulfillsRequestId?: string
}

export interface SetWorkspaceMembershipResult {
  outcome: 'added' | 'changed' | 'unchanged'
  /** The target's effective role before the call: an explicit grant, or derived organization admin. */
  previousRole: PermissionType | null
  /** The target's role after the call; under `raise`, their higher existing role when kept. */
  role: PermissionType
  /** The member as the workspace roster shows them, read in the same transaction. */
  member: WorkspaceMemberRow
}

/**
 * A pending invitation granting this workspace to the target appeared after the
 * invitation locks were chosen. Nothing was written; retry the transaction.
 */
class WorkspaceMembershipInvitationsChangedError extends TransactionRetryRequestedError {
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
  const [target] = await tx
    .select({ email: user.email, name: user.name, image: user.image })
    .from(user)
    .where(eq(user.id, params.userId))
    .limit(1)
  const candidates = await readPendingWorkspaceInvitationIds(tx, params.workspaceId, target?.email)
  await acquireInvitationMutationLocks(tx, {
    invitationIds: candidates,
    workspaceIds: [params.workspaceId],
  })
  await acquireOrganizationUserMutationLocks(tx, {
    userId: params.userId,
    organizationIds: [params.organizationId],
  })
  /** Creating an invitation takes the workspace's key, so the set can no longer grow. */
  const current = await readPendingWorkspaceInvitationIds(tx, params.workspaceId, target?.email)
  const locked = new Set(candidates)
  if (current.some((id) => !locked.has(id))) throw new WorkspaceMembershipInvitationsChangedError()
  return {
    workspaceId: params.workspaceId,
    userId: params.userId,
    invitationIds: current,
    target: target ?? null,
  }
}

/**
 * Sets a member of the workspace's organization to `role` in the workspace, without an invitation,
 * and withdraws this workspace from their pending invitations: the one writer of an organization
 * member's workspace access outside the role editor and invitation acceptance. Runs in the
 * caller's transaction, which must already hold {@link acquireWorkspaceMembershipLocks} for this
 * workspace and user; row locks follow member → workspace → permissions. A change commits with its
 * audit record, the "you were added" email when asked for, and the close of a pending request it
 * answers. After commit, call `reconcileWorkspacePermissionCredentials` unless the outcome is
 * `unchanged`.
 */
export async function setWorkspaceMembershipTx(
  tx: DbTransaction,
  locks: WorkspaceMembershipLocks,
  input: SetWorkspaceMembershipInput
): Promise<SetWorkspaceMembershipResult> {
  if (locks.workspaceId !== input.workspaceId || locks.userId !== input.userId) {
    throw new Error('Workspace membership locks were taken for a different workspace or user')
  }
  const { workspaceId, organizationId, userId, role, actor, mode } = input

  const lockUserIds = [...new Set(actor.kind === 'user' ? [actor.userId, userId] : [userId])]
  const members = new Map(
    (await lockOrganizationMemberRows(tx, organizationId, lockUserIds)).map((row) => [
      row.userId,
      row,
    ])
  )

  const [workspaceRow] = await tx
    .select({
      /** Only a team organization admits members; a personal organization's workspace is not one. */
      teamOrganizationId: payerOrganizationIdSql(workspace.organizationId),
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
  if (
    !workspaceRow ||
    workspaceRow.archivedAt ||
    workspaceRow.teamOrganizationId !== organizationId ||
    (actor.kind === 'organization_api_key' && actor.organizationId !== organizationId)
  ) {
    throw new OrchestrationError('not_found', 'Workspace not found')
  }
  if (workspaceRow.retiredAt) {
    throw new ForbiddenOperationError('WORKSPACE_RETIRED', WORKSPACE_RETIRED_MESSAGE)
  }
  if (actor.kind === 'user') await assertActorStanding(tx, actor.userId, mode, members, workspaceId)
  if (mode === 'set' && workspaceRow.memberUserId) {
    throw new OrchestrationError(
      'conflict',
      "A member workspace's access belongs to its member and cannot be set here"
    )
  }

  const targetMember = members.get(userId)
  const target = locks.target
  if (!targetMember || !target) {
    throw new OrchestrationError('not_found', 'User is not a member of this organization')
  }
  /**
   * May take the permission-group lock ahead of the target's `permissions` row below. Safe: any
   * other writer of that row is already serialized with this one, by the workspace row locked
   * above or by the workspace's invitation key and organization mutation lock, which
   * {@link acquireWorkspaceMembershipLocks} took.
   */
  await input.validateLocked?.(tx)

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

  /** An organization admin already holds Admin through their organization role. */
  const derivedAdmin = isOrgAdminRole(targetMember.role)
  const previousRole: PermissionType | null = derivedAdmin
    ? 'admin'
    : (existing?.permissionType ?? null)
  const nextRole =
    mode === 'raise' && previousRole && permissionSatisfies(previousRole, role)
      ? previousRole
      : role
  let joinedAt = existing?.createdAt ?? targetMember.createdAt
  let outcome: SetWorkspaceMembershipResult['outcome'] = 'unchanged'

  /** Only a change is refused; repeating the role a directory, a person, or the organization set is not. */
  if (previousRole !== nextRole) {
    const inheritedViolation = findInheritedRoleViolation([{ userId, permissions: nextRole }], {
      ownerId: workspaceRow.ownerId,
      billedAccountUserId: workspaceRow.billedAccountUserId,
      orgAdminUserIds: new Set(derivedAdmin ? [userId] : []),
    })
    if (inheritedViolation) throw new OrchestrationError('validation', inheritedViolation)

    await assertWorkspaceAccessNotScimManaged({
      organizationId,
      userId,
      workspaceIds: [workspaceId],
      executor: tx,
    })

    if (previousRole === 'admin') {
      await assertAnotherExplicitWorkspaceAdmin(tx, workspaceId, [userId])
    }

    const now = new Date()
    if (!existing) {
      const inserted = await tx
        .insert(permissions)
        .values({
          id: generateId(),
          entityType: 'workspace',
          entityId: workspaceId,
          userId,
          permissionType: nextRole,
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
    } else {
      await tx
        .update(permissions)
        .set({ permissionType: nextRole, updatedAt: now })
        .where(eq(permissions.id, existing.id))
      outcome = 'changed'
    }
  }

  if (outcome !== 'unchanged') {
    for (const invitationId of locks.invitationIds) {
      await revokeInvitationWorkspaceGrantTx(tx, { invitationId, workspaceId })
    }
    await recordWorkspaceMembershipAuditTx(tx, input.audit, {
      workspaceId,
      organizationId,
      action: outcome === 'added' ? AuditAction.MEMBER_ADDED : AuditAction.MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: workspaceId,
      resourceName: target.email,
      description:
        outcome === 'added'
          ? `Added organization member ${target.email} as ${nextRole}`
          : `Changed permissions for ${target.email} from ${previousRole} to ${nextRole}`,
      metadata: {
        targetUserId: userId,
        targetEmail: target.email,
        previousRole,
        newRole: nextRole,
        outcome,
        requestContext: input.requestContext ?? null,
      },
    })
    if (outcome === 'added' && input.notify) {
      const payload: DirectGrantEmailPayload = {
        email: target.email,
        inviterName: input.notify.inviterName,
        workspaceId,
        workspaceName: input.notify.workspaceName,
        ...(input.notify.sourceOperationId
          ? { sourceOperationId: input.notify.sourceOperationId }
          : {}),
      }
      await enqueueOutboxEvent(tx, DIRECT_GRANT_EMAIL_EVENT_TYPE, payload)
    }
    if (!input.fulfillsRequestId)
      await closeSatisfiedMembershipRequestTx(tx, {
        organizationId,
        workspaceId,
        userId,
        permission: nextRole,
        grantedBy: actor,
      })
  }

  return {
    outcome,
    previousRole,
    role: nextRole,
    member: {
      userId,
      email: target.email,
      name: target.name,
      image: target.image,
      role: nextRole,
      /** The target belongs to the workspace's organization. */
      isExternal: false,
      joinedAt,
    },
  }
}

/**
 * The acting person's standing, read under the locks just taken: an owner or admin of the
 * organization to `set`, an admin of the workspace (explicitly or through the organization) to
 * `raise`.
 */
async function assertActorStanding(
  tx: DbTransaction,
  actorId: string,
  mode: SetWorkspaceMembershipInput['mode'],
  members: ReadonlyMap<string, { role: string }>,
  workspaceId: string
): Promise<void> {
  if (isOrgAdminRole(members.get(actorId)?.role)) return
  if (mode === 'set') throw new OrganizationAdminRequiredError()
  const [explicit] = await tx
    .select({ permissionType: permissions.permissionType })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        eq(permissions.userId, actorId)
      )
    )
    .for('update')
    .limit(1)
  if (explicit?.permissionType !== 'admin')
    throw new OrchestrationError(
      'conflict',
      'Your workspace permissions changed. Review the selection and try again.'
    )
}

/** Records an audit entry about workspace membership as `source` names its actor. */
export async function recordWorkspaceMembershipAuditTx(
  tx: DbTransaction,
  source: WorkspaceMembershipAuditSource,
  entry: Pick<AuditLogParams, 'action' | 'resourceType' | 'resourceName' | 'description'> & {
    workspaceId: string
    organizationId: string
    resourceId: string
    metadata: Record<string, unknown>
  }
): Promise<void> {
  const { organizationId, ...rest } = entry
  if ('principal' in source) {
    await recordUseCaseAuditTx(
      tx,
      { ...source, workspaceId: entry.workspaceId, organizationId },
      rest
    )
    return
  }
  await recordAuditOnce(
    source.idempotencyKey ?? generateShortId(),
    {
      ...rest,
      actorId: source.actor.id,
      actorName: source.actor.name,
      actorEmail: source.actor.email,
      metadata: { ...source.metadata, ...rest.metadata, organizationId },
      request: source.request,
    },
    tx
  )
}

/**
 * {@link setWorkspaceMembershipTx} in a transaction of its own, for a caller with
 * nothing else to commit alongside it. A changed invitation set retries like any
 * contention, and contention outlasting every attempt is a {@link WorkspaceBusyError}.
 */
export async function setWorkspaceMembership(
  input: SetWorkspaceMembershipInput
): Promise<SetWorkspaceMembershipResult> {
  const result = await withWorkspacePermissionTransaction(input.workspaceId, async (tx) =>
    setWorkspaceMembershipTx(
      tx,
      await acquireWorkspaceMembershipLocks(tx, {
        workspaceId: input.workspaceId,
        organizationId: input.organizationId,
        userId: input.userId,
      }),
      input
    )
  )
  if (result.outcome !== 'unchanged') {
    await reconcileWorkspacePermissionCredentials(
      input.workspaceId,
      input.actor.kind === 'user' ? input.actor.userId : null
    )
  }
  return result
}
