import { createHash } from 'node:crypto'
import { workspace } from '@sim/db/schema'
import {
  type PermissionType,
  permissionSatisfies,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { eq } from 'drizzle-orm'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  DIRECT_GRANT_EMAIL_EVENT_TYPE,
  type DirectGrantEmailPayload,
} from '@/lib/invitations/direct-grant-event'
import {
  acquireWorkspaceMembershipLocks,
  type SetWorkspaceMembershipResult,
  setWorkspaceMembershipTx,
} from '@/lib/workspaces/permissions/membership-store'
import { WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'
import { loadAccessRequestMembership } from '@/ee/access-requests/lib/application/authorization'
import {
  type AccessRequestPrincipal,
  accessRequestOperations,
} from '@/ee/access-requests/lib/application/operations'
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'
import { isAccessRequestExpired } from '@/ee/access-requests/lib/filing'
import { presentAccessRequest, type StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import { isAccessRequestEnabled } from '@/ee/access-requests/lib/settings'
import type { WorkspaceMembershipTarget } from '@/ee/access-requests/lib/targets'
import type { AccessRequestPreview } from '@/ee/access-requests/lib/types'

type MembershipPreview = Extract<AccessRequestPreview, { resolutionKind: 'workspace_membership' }>

/**
 * Whether `actor` is party to the request: the person it is for, or the user or key that filed
 * it. Nobody resolves a membership request they are party to, so an invitation that needs an
 * organization admin's approval cannot be approved by its own inviter.
 */
function isPartyToRequest(row: StoredAccessRequest, actor: AccessRequestActor): boolean {
  return actor.kind === 'user'
    ? actor.userId === row.requesterId || actor.userId === row.filedByUserId
    : actor.keyId === row.filedByApiKeyId
}

export function assertNotPartyToRequest(row: StoredAccessRequest, actor: AccessRequestActor) {
  if (isPartyToRequest(row, actor))
    throw new OrchestrationError(
      'forbidden',
      'Another organization admin must resolve a request you filed or that is for you'
    )
}

/**
 * The request as it stands: whether the workspace is live in the request's organization, whether
 * the requester is still the organization member it was filed for, and their current permission
 * in the workspace. The membership locks a resolve takes serialize every writer of that access,
 * so these reads hold until the transaction ends.
 */
export async function loadMembershipPreview(
  executor: DbOrTx,
  row: StoredAccessRequest,
  target: WorkspaceMembershipTarget,
  actor: AccessRequestActor
): Promise<MembershipPreview> {
  if (!row.workspaceId)
    throw new OrchestrationError('internal', 'Membership request has no workspace')
  const request = await presentAccessRequest(executor, row)
  const [scope] = await executor
    .select({
      name: workspace.name,
      organizationId: workspace.organizationId,
      archivedAt: workspace.archivedAt,
      retiredAt: workspace.retiredAt,
      memberUserId: workspace.memberUserId,
    })
    .from(workspace)
    .where(eq(workspace.id, row.workspaceId))
    .limit(1)
  const live = Boolean(scope && !scope.archivedAt && scope.organizationId === row.organizationId)
  const membership = live
    ? await loadAccessRequestMembership(
        executor,
        row.requesterId,
        { kind: 'organization', organizationId: row.organizationId },
        row.organizationId
      )
    : null
  const currentPermission = membership
    ? await resolveEffectiveWorkspacePermission(
        row.requesterId,
        row.workspaceId,
        row.organizationId,
        executor
      )
    : null
  const enabled = await isAccessRequestEnabled(row.organizationId, executor)
  const unavailableReason =
    row.status !== 'pending'
      ? 'This request has already been resolved.'
      : !enabled
        ? 'Access requests are turned off for this organization.'
        : isAccessRequestExpired(row)
          ? 'This request expired. Invite them again to send a new one.'
          : !live
            ? 'The workspace was deleted.'
            : scope?.retiredAt
              ? WORKSPACE_RETIRED_MESSAGE
              : scope?.memberUserId
                ? 'A member workspace’s access belongs to its member.'
                : !membership
                  ? 'They are no longer a member of this organization.'
                  : membership.membershipId !== row.membershipId
                    ? 'Their organization membership changed. Invite them again to send a new request.'
                    : permissionSatisfies(currentPermission, target.permission)
                      ? 'They already have this access or more.'
                      : isPartyToRequest(row, actor)
                        ? 'Another organization admin must resolve a request you filed or that is for you.'
                        : null
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        requestId: row.id,
        status: row.status,
        target,
        workspace: scope
          ? { organizationId: scope.organizationId, live, retired: Boolean(scope.retiredAt) }
          : null,
        membership: membership?.membershipId ?? null,
        currentPermission,
        enabled,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        unavailableReason,
      })
    )
    .digest('hex')
  return {
    resolutionKind: 'workspace_membership',
    request,
    changes: [],
    impact: {
      memberCount: 1,
      workspaceCount: 1,
      workspaceNames: scope ? [scope.name] : [],
      truncated: false,
    },
    group: null,
    currentLimitCredits: null,
    newLimitCredits: null,
    membership: {
      workspace: { id: row.workspaceId, name: scope?.name ?? request.targetLabel },
      requestedPermission: target.permission,
      currentPermission,
      appliedPermission: null,
    },
    fingerprint,
    canApply: !unavailableReason,
    unavailableReason,
  }
}

/**
 * The permission an approval grants: the requested one unless the approver lowers it, and above
 * any the requester already holds, so approval never takes access away.
 */
function chooseAppliedPermission(
  preview: MembershipPreview,
  chosen: PermissionType | undefined
): PermissionType {
  const { requestedPermission, currentPermission } = preview.membership
  const permission = chosen ?? requestedPermission
  if (!permissionSatisfies(requestedPermission, permission))
    throw new OrchestrationError(
      'validation',
      'Grant the requested permission or a lower one, never a higher one'
    )
  if (permissionSatisfies(currentPermission, permission))
    throw new OrchestrationError(
      'validation',
      'They already have this permission or more. Choose a higher one, up to the requested permission'
    )
  return permission
}

/**
 * Adds the requester to the workspace at the chosen permission inside the resolve transaction,
 * which already holds {@link acquireWorkspaceMembershipLocks} for this workspace and person (the
 * call here re-enters them for the token). Tells the requester they were added, as an instant
 * invitation does.
 */
export async function applyMembershipRequest(
  executor: DbTransaction,
  row: StoredAccessRequest,
  preview: MembershipPreview,
  chosen: PermissionType | undefined,
  source: {
    actor: AccessRequestActor
    principal: AccessRequestPrincipal
    request?: OrchestrationRequestContext
  }
): Promise<{ appliedPermission: PermissionType; result: SetWorkspaceMembershipResult }> {
  const appliedPermission = chooseAppliedPermission(preview, chosen)
  const workspaceId = preview.membership.workspace.id
  const locks = await acquireWorkspaceMembershipLocks(executor, {
    workspaceId,
    organizationId: row.organizationId,
    userId: row.requesterId,
  })
  const result = await setWorkspaceMembershipTx(executor, locks, {
    workspaceId,
    organizationId: row.organizationId,
    userId: row.requesterId,
    role: appliedPermission,
    actor:
      source.actor.kind === 'user'
        ? { kind: 'user', userId: source.actor.userId }
        : { kind: 'organization', organizationId: row.organizationId },
    audit: {
      operation: accessRequestOperations.resolve,
      principal: source.principal,
      request: source.request,
    },
  })
  if (result.outcome === 'added') {
    const payload: DirectGrantEmailPayload = {
      email: result.member.email,
      inviterName: row.filedByName ?? 'An organization admin',
      workspaceId,
      workspaceName: preview.membership.workspace.name,
    }
    await enqueueOutboxEvent(executor, DIRECT_GRANT_EMAIL_EVENT_TYPE, payload)
  }
  return { appliedPermission, result }
}

/**
 * Takes the locks a membership request's apply needs, before any other lock: the workspace
 * membership locks, then the workspace row. Archiving a workspace locks its row before it cancels
 * the workspace's requests, so the row is held here ahead of the request row the apply locks next.
 */
export async function lockMembershipRequest(
  executor: DbTransaction,
  row: StoredAccessRequest
): Promise<void> {
  if (!row.workspaceId) return
  await acquireWorkspaceMembershipLocks(executor, {
    workspaceId: row.workspaceId,
    organizationId: row.organizationId,
    userId: row.requesterId,
  })
  await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, row.workspaceId))
    .for('update')
}
