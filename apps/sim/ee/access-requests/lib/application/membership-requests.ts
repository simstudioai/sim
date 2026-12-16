import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { foldedEmail, member, permissions, user } from '@sim/db/schema'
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
import { withTransactionRetry } from '@/lib/db/transaction'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { resolveVerifiedUserAccessControlContext } from '@/lib/permission-groups/resolve.server'
import {
  hasActiveAccount,
  loadAccessRequestMembership,
} from '@/ee/access-requests/lib/application/authorization'
import {
  ACCESS_REQUEST_EXPIRED_REASON,
  WORKSPACE_MEMBERSHIP_REQUEST_TTL_MS,
} from '@/ee/access-requests/lib/constants'
import {
  accessRequestFilingColumns,
  accessRequestScopeKey,
  beginAccessRequestFiling,
  decideAccessRequest,
  findPendingAccessRequest,
  insertAccessRequest,
  isAccessRequestExpired,
} from '@/ee/access-requests/lib/filing'
import type { StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import {
  WORKSPACE_MEMBERSHIP_TARGET_KEY,
  type WorkspaceMembershipTarget,
} from '@/ee/access-requests/lib/targets'
import { loadWorkspaceScope } from '@/ee/access-requests/lib/workspace-scope'

export interface FileWorkspaceMembershipRequestInput {
  /** The workspace admin inviting, already authorized for the workspace by the invitation. */
  inviterId: string
  inviterName: string
  workspaceId: string
  organizationId: string
  /** The person invited, as the invitation found them by email. */
  invitee: { id: string; email: string }
  permission: PermissionType
  /** The invitation operation and caller, which the request's audit record names. */
  audit: Omit<UseCaseAuditSource, 'workspaceId' | 'organizationId'>
  /** Reauthorizes the calling credential against the workspace once its rows are locked. */
  authorizeLocked?: (tx: DbTransaction) => Promise<void>
}

export type FileWorkspaceMembershipRequestResult =
  | { outcome: 'requested'; requestId: string; alreadyPending: boolean }
  | { outcome: 'refused'; error: string }

/** The refusal for someone an invitation needing approval cannot reach. */
export function notInOrganizationRefusal(email: string): string {
  return `${email} isn't in your organization yet. Ask an organization admin to invite them.`
}

/** The account an invitation names, and their role in `organizationId` if they belong to it. */
export async function findInvitee(
  email: string,
  organizationId: string
): Promise<{ id: string; email: string; organizationRole: string | null } | null> {
  const [invitee] = await db
    .select({ id: user.id, role: member.role })
    .from(user)
    .leftJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, organizationId)))
    .where(eq(foldedEmail(user.email), normalizeEmail(email)))
    .limit(1)
  return invitee
    ? { id: invitee.id, email: normalizeEmail(email), organizationRole: invitee.role }
    : null
}

/** Whether the inviter's group in `workspaceId` turns their invitations into requests. */
export async function groupRequiresInvitationApproval(
  inviterId: string,
  workspaceId: string,
  organizationId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  const { config } = await resolveVerifiedUserAccessControlContext(
    inviterId,
    workspaceId,
    organizationId,
    executor
  )
  return config?.invitationApproval === 'required'
}

/**
 * Whether invitations `inviterId` sends to `workspaceId` need an organization admin's approval:
 * their group there requires it and they are not an owner or admin of the organization, who
 * approve such requests. Pass `inviterRole` when the caller has already read it.
 */
export async function requiresInvitationApproval(
  inviterId: string,
  workspaceId: string,
  organizationId: string | null,
  executor: DbOrTx = db,
  inviterRole?: string | null
): Promise<boolean> {
  if (!organizationId) return false
  const role =
    inviterRole !== undefined
      ? inviterRole
      : ((
          await executor
            .select({ role: member.role })
            .from(member)
            .where(and(eq(member.userId, inviterId), eq(member.organizationId, organizationId)))
            .limit(1)
        )[0]?.role ?? null)
  if (isOrgAdminRole(role)) return false
  return groupRequiresInvitationApproval(inviterId, workspaceId, organizationId, executor)
}

/**
 * Turns one invitation into a request for an organization admin to add the invitee to the
 * workspace. The invitation's earlier decisions are taken again under the organization's locks,
 * since any of them may have changed since.
 */
export async function fileWorkspaceMembershipRequest(
  input: FileWorkspaceMembershipRequestInput
): Promise<FileWorkspaceMembershipRequestResult> {
  const { organizationId, workspaceId, inviterId, invitee } = input
  return withTransactionRetry(
    async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      await beginAccessRequestFiling(tx, organizationId)
      const workspaceName = await assertInviterMayRequest(tx, input)
      await input.authorizeLocked?.(tx)

      const membership = await loadAccessRequestMembership(
        tx,
        invitee.id,
        { kind: 'organization', organizationId },
        organizationId,
        true
      )
      if (!membership?.organizationMemberId)
        return { outcome: 'refused', error: notInOrganizationRefusal(invitee.email) }
      const current = await resolveEffectiveWorkspacePermission(
        invitee.id,
        workspaceId,
        organizationId,
        tx,
        { forUpdate: true }
      )
      if (permissionSatisfies(current, input.permission))
        return {
          outcome: 'refused',
          error: `${invitee.email} already has this access to the workspace.`,
        }

      const scopeKey = accessRequestScopeKey({ kind: 'workspace', workspaceId })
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
        closed = await decideAccessRequest(tx, pending.id, {
          status: 'closed',
          decisionReason: isAccessRequestExpired(pending)
            ? ACCESS_REQUEST_EXPIRED_REASON
            : 'Their organization membership changed after this request was created.',
        })
      }

      const target: WorkspaceMembershipTarget = {
        kind: 'workspace_membership',
        id: 'member',
        permission: input.permission,
      }
      const row = await insertAccessRequest(
        tx,
        {
          organizationId,
          requesterId: invitee.id,
          workspaceId,
          scopeKey,
          targetKey: WORKSPACE_MEMBERSHIP_TARGET_KEY,
          target,
          targetLabel: `Join ${workspaceName}`,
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
    },
    { label: 'access_requests.file_membership' }
  )
}

/**
 * The inviter is still an active admin of a live workspace in the organization, and their group
 * there still turns invitations into requests. Locks the rows their standing rests on, as sending
 * an invitation does. Returns the workspace's name.
 */
async function assertInviterMayRequest(
  tx: DbTransaction,
  input: FileWorkspaceMembershipRequestInput
): Promise<string> {
  const { organizationId, workspaceId, inviterId } = input
  if (!(await hasActiveAccount(tx, inviterId, true)))
    throw new OrchestrationError('not_found', 'Workspace not found')
  const [inviterMembership] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, inviterId), eq(member.organizationId, organizationId)))
    .for('update')
  const scope = await loadWorkspaceScope(tx, workspaceId, organizationId, { lock: 'share' })
  if (scope.state === 'gone' || !scope.name)
    throw new OrchestrationError(
      'conflict',
      'A selected workspace changed organizations. Review the selection and try again.'
    )
  if (scope.state !== 'live')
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
  if (
    !(await requiresInvitationApproval(
      inviterId,
      workspaceId,
      organizationId,
      tx,
      inviterMembership?.role ?? null
    ))
  )
    throw new OrchestrationError(
      'conflict',
      'Your organization changed how invitations work. Send the invitation again.'
    )
  return scope.name
}
