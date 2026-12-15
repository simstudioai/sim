import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { foldedEmail, member, permissions, user, workspace } from '@sim/db/schema'
import {
  isOrgAdminRole,
  type PermissionType,
  permissionSatisfies,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  recordUseCaseAuditTx,
  type UseCaseAuditSource,
} from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { resolveVerifiedUserAccessControlContext } from '@/lib/permission-groups/resolve.server'
import {
  hasActiveAccount,
  loadAccessRequestMembership,
} from '@/ee/access-requests/lib/application/authorization'
import {
  WORKSPACE_MEMBERSHIP_REQUEST_EXPIRED_REASON,
  WORKSPACE_MEMBERSHIP_REQUEST_TTL_MS,
} from '@/ee/access-requests/lib/constants'
import {
  accessRequestFilingColumns,
  beginAccessRequestFiling,
  closeAccessRequest,
  findPendingAccessRequest,
  insertAccessRequest,
  isAccessRequestExpired,
} from '@/ee/access-requests/lib/filing'
import type { StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import {
  WORKSPACE_MEMBERSHIP_TARGET_KEY,
  type WorkspaceMembershipTarget,
} from '@/ee/access-requests/lib/targets'

export interface FileWorkspaceMembershipRequestInput {
  /** The workspace admin inviting, already authorized for the workspace by the invitation. */
  inviterId: string
  inviterName: string
  workspaceId: string
  organizationId: string
  email: string
  permission: PermissionType
  /** The invitation operation and caller, which the request's audit record names. */
  audit: Omit<UseCaseAuditSource, 'workspaceId' | 'organizationId'>
}

export type FileWorkspaceMembershipRequestResult =
  | { outcome: 'requested'; requestId: string; alreadyPending: boolean }
  | { outcome: 'refused'; error: string }

/**
 * Whether invitations `inviterId` sends to `workspaceId` need an organization admin's approval:
 * their group there requires it and they are not an owner or admin of the organization, who
 * approve such requests and may set workspace access directly.
 */
export async function requiresInvitationApproval(
  inviterId: string,
  workspaceId: string,
  organizationId: string | null,
  executor: DbTransaction | typeof db = db
): Promise<boolean> {
  if (!organizationId) return false
  const [inviterMembership] = await executor
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, inviterId), eq(member.organizationId, organizationId)))
    .limit(1)
  if (isOrgAdminRole(inviterMembership?.role)) return false
  const { config } = await resolveVerifiedUserAccessControlContext(
    inviterId,
    workspaceId,
    organizationId,
    executor
  )
  return config?.invitationApproval === 'required'
}

/** What the request asks for, read back as a stored target. */
function membershipTarget(permission: PermissionType): WorkspaceMembershipTarget {
  return { kind: 'workspace_membership', id: 'member', permission }
}

/**
 * Turns one invitation into a request that an organization admin adds `email` to the workspace
 * at `permission`. Only a member of the workspace's organization can be requested; anyone else
 * is refused for this address, with no invitation and no request. A second invitation while one
 * is pending returns that request. The decisions the invitation made before this transaction —
 * the inviter is a workspace admin whose group requires approval — are taken again under the
 * organization's locks.
 */
export async function fileWorkspaceMembershipRequest(
  input: FileWorkspaceMembershipRequestInput
): Promise<FileWorkspaceMembershipRequestResult> {
  const email = normalizeEmail(input.email)
  const notInOrganization: FileWorkspaceMembershipRequestResult = {
    outcome: 'refused',
    error: `${email} isn't in your organization yet. Ask an organization admin to invite them.`,
  }
  const [invitee] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(foldedEmail(user.email), email))
    .limit(1)
  if (!invitee) return notInOrganization

  return db.transaction(async (tx) => {
    const { organizationId, workspaceId, inviterId } = input
    await acquireOrganizationMutationLock(tx, organizationId)
    await beginAccessRequestFiling(tx, organizationId)
    await assertInviterMayRequest(tx, input)

    const membership = await loadAccessRequestMembership(
      tx,
      invitee.id,
      { kind: 'organization', organizationId },
      organizationId,
      true
    )
    if (!membership?.organizationMemberId) return notInOrganization
    const current = await resolveEffectiveWorkspacePermission(
      invitee.id,
      workspaceId,
      organizationId,
      tx,
      { forUpdate: true }
    )
    if (permissionSatisfies(current, input.permission))
      return { outcome: 'refused', error: `${email} already has this access to the workspace.` }

    const scopeKey = `workspace:${workspaceId}`
    const pending = await findPendingAccessRequest(tx, {
      organizationId,
      requesterId: invitee.id,
      scopeKey,
      targetKey: WORKSPACE_MEMBERSHIP_TARGET_KEY,
    })
    let closed: StoredAccessRequest | undefined
    if (pending) {
      if (!isAccessRequestExpired(pending) && pending.membershipId === membership.membershipId)
        return { outcome: 'requested', requestId: pending.id, alreadyPending: true }
      closed = await closeAccessRequest(tx, pending.id, {
        status: 'closed',
        reason: isAccessRequestExpired(pending)
          ? WORKSPACE_MEMBERSHIP_REQUEST_EXPIRED_REASON
          : 'Their organization membership changed after this request was created.',
      })
    }

    const [scope] = await tx
      .select({ name: workspace.name })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .limit(1)
    const target = membershipTarget(input.permission)
    const row = await insertAccessRequest(
      tx,
      {
        organizationId,
        requesterId: invitee.id,
        workspaceId,
        scopeKey,
        targetKey: WORKSPACE_MEMBERSHIP_TARGET_KEY,
        target,
        targetLabel: `Join ${scope?.name ?? 'workspace'}`,
        membershipId: membership.membershipId,
        groupId: null,
        groupName: null,
        reason: '',
        ...accessRequestFilingColumns({ kind: 'user', id: inviterId, name: input.inviterName }),
        requestContext: null,
        expiresAt: new Date(Date.now() + WORKSPACE_MEMBERSHIP_REQUEST_TTL_MS),
      },
      'other'
    )

    const source = { ...input.audit, workspaceId, organizationId }
    if (closed)
      await recordUseCaseAuditTx(tx, source, {
        action: AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED,
        resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
        resourceId: closed.id,
        metadata: { target: closed.target, requesterId: invitee.id },
      })
    await recordUseCaseAuditTx(tx, source, {
      action: AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
      resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
      resourceId: row.id,
      metadata: { target, requesterId: invitee.id, filedBy: { kind: 'user', id: inviterId } },
    })
    return { outcome: 'requested', requestId: row.id, alreadyPending: false }
  })
}

/**
 * The inviter is still an admin of a live workspace in the organization, and their group there
 * still turns invitations into requests. Locks the rows their standing rests on, as sending an
 * invitation does.
 */
async function assertInviterMayRequest(
  tx: DbTransaction,
  input: FileWorkspaceMembershipRequestInput
): Promise<void> {
  const { organizationId, workspaceId, inviterId } = input
  if (!(await hasActiveAccount(tx, inviterId, true)))
    throw new OrchestrationError('not_found', 'Workspace not found')
  await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, inviterId), eq(member.organizationId, organizationId)))
    .for('update')
  const [scope] = await tx
    .select({
      organizationId: workspace.organizationId,
      archivedAt: workspace.archivedAt,
      retiredAt: workspace.retiredAt,
      memberUserId: workspace.memberUserId,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .for('share')
    .limit(1)
  if (!scope || scope.archivedAt || scope.organizationId !== organizationId)
    throw new OrchestrationError(
      'conflict',
      'A selected workspace changed organizations. Review the selection and try again.'
    )
  if (scope.retiredAt || scope.memberUserId)
    throw new OrchestrationError('conflict', 'People cannot be added to this workspace.')
  await tx
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        eq(permissions.userId, inviterId)
      )
    )
    .for('update')
  const role = await resolveEffectiveWorkspacePermission(inviterId, workspaceId, organizationId, tx)
  if (role !== 'admin')
    throw new OrchestrationError(
      'conflict',
      'Your workspace permissions changed. Review the selection and try again.'
    )
  if (!(await requiresInvitationApproval(inviterId, workspaceId, organizationId, tx)))
    throw new OrchestrationError(
      'conflict',
      'Your organization changed how invitations work. Send the invitation again.'
    )
}
