import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { foldedEmail, member, permissions, user } from '@sim/db/schema'
import {
  permissionSatisfies,
  type PermissionType,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { normalizeEmail } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import {
  hasActiveAccount,
  loadAccessRequestMembership,
} from '@/lib/access-requests/application/authorization'
import {
  ACCESS_REQUEST_EXPIRED_REASON,
  WORKSPACE_MEMBERSHIP_REQUEST_TTL_MS,
} from '@/lib/access-requests/constants'
import {
  accessRequestFilingColumns,
  accessRequestScopeKey,
  beginAccessRequestFiling,
  decidePendingAccessRequest,
  findPendingAccessRequest,
  insertAccessRequest,
  isAccessRequestExpired,
} from '@/lib/access-requests/filing'
import {
  InvitationApprovalChangedError,
  needsInvitationApproval,
  readInvitationApproval,
} from '@/lib/access-requests/invitation-approval'
import type { StoredAccessRequest } from '@/lib/access-requests/repository'
import {
  WORKSPACE_MEMBERSHIP_TARGET_KEY,
  type WorkspaceMembershipTarget,
} from '@/lib/access-requests/targets'
import { loadWorkspaceScope } from '@/lib/access-requests/workspace-scope'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { withTransactionRetry } from '@/lib/db/transaction'
import type { DbTransaction } from '@/lib/db/types'
import { lockOrganizationMemberRows } from '@/lib/organizations/members/locks'
import { assertSeatClassAllowsWorkspaces } from '@/lib/organizations/members/seat-class'
import { assertWorkspaceAccessNotScimManaged } from '@/lib/scim/managed-membership'
import {
  recordWorkspaceMembershipAuditTx,
  type WorkspaceMembershipAuditSource,
} from '@/lib/workspaces/permissions/membership-store'

export interface FileWorkspaceMembershipRequestInput {
  /** The workspace admin inviting, already authorized for the workspace by the invitation. */
  inviterId: string
  /** Whether the inviter acts as themselves, so their approver standing counts. */
  inviterHoldsGrants: boolean
  inviterName: string
  workspaceId: string
  organizationId: string
  /** The person invited, as the invitation found them by email. */
  invitee: { id: string; email: string }
  permission: PermissionType
  /** Who the request's audit record names: the inviting caller, or the invitee accepting. */
  audit: WorkspaceMembershipAuditSource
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

/**
 * Turns one invitation into a request for an organization admin to add the invitee to the
 * workspace. The invitation's earlier decisions are taken again under the organization's locks,
 * since any of them may have changed since.
 */
export async function fileWorkspaceMembershipRequest(
  input: FileWorkspaceMembershipRequestInput
): Promise<FileWorkspaceMembershipRequestResult> {
  return withTransactionRetry((tx) => fileWorkspaceMembershipRequestTx(tx, input), {
    label: 'access_requests.file_membership',
  })
}

/**
 * {@link fileWorkspaceMembershipRequest} in the caller's transaction, for invitation acceptance,
 * which already holds the invitation and workspace locks that precede the organization's.
 */
export async function fileWorkspaceMembershipRequestTx(
  tx: DbTransaction,
  input: FileWorkspaceMembershipRequestInput
): Promise<FileWorkspaceMembershipRequestResult> {
  const { organizationId, workspaceId, inviterId, invitee } = input
  await acquireOrganizationMutationLock(tx, organizationId)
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
  /** Access the directory sets could never be approved, so it is refused as an invitation is. */
  await assertWorkspaceAccessNotScimManaged({
    organizationId,
    userId: invitee.id,
    workspaceIds: [workspaceId],
    executor: tx,
  })
  /** The permission-group lock comes after the rows above, as every invitation write takes it. */
  await beginAccessRequestFiling(tx, organizationId)
  if (
    !needsInvitationApproval(
      await readInvitationApproval(inviterId, workspaceId, {
        holdsGrants: input.inviterHoldsGrants,
        executor: tx,
      })
    )
  )
    throw new InvitationApprovalChangedError()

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
    closed = await decidePendingAccessRequest(tx, pending.id, {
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

  if (closed)
    await recordWorkspaceMembershipAuditTx(tx, input.audit, {
      workspaceId,
      organizationId,
      action: AuditAction.PERMISSION_ACCESS_REQUEST_CLOSED,
      resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
      resourceId: closed.id,
      metadata: { target: closed.target, requesterId: invitee.id },
    })
  await recordWorkspaceMembershipAuditTx(tx, input.audit, {
    workspaceId,
    organizationId,
    action: AuditAction.PERMISSION_ACCESS_REQUEST_CREATED,
    resourceType: AuditResourceType.PERMISSION_ACCESS_REQUEST,
    resourceId: row.id,
    metadata: { target, requesterId: invitee.id, filedBy: { kind: 'user', id: inviterId } },
  })
  return { outcome: 'requested', requestId: row.id, alreadyPending: false }
}

/**
 * The inviter is still an active admin of a live workspace in the organization. Locks the rows
 * their standing and the invitee's access rest on, in the documented order: both member rows,
 * the workspace, then permissions. Returns the workspace's name.
 */
async function assertInviterMayRequest(
  tx: DbTransaction,
  input: FileWorkspaceMembershipRequestInput
): Promise<string> {
  const { organizationId, workspaceId, inviterId } = input
  if (!(await hasActiveAccount(tx, inviterId, true)))
    throw new OrchestrationError('not_found', 'Workspace not found')
  const members = await lockOrganizationMemberRows(tx, organizationId, [
    inviterId,
    input.invitee.id,
  ])
  assertSeatClassAllowsWorkspaces(members.find((row) => row.userId === input.invitee.id)?.seatClass)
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
  return scope.name
}
