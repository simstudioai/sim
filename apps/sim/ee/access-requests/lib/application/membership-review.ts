import { createHash } from 'node:crypto'
import { workspace } from '@sim/db/schema'
import {
  permissionSatisfies,
  type PermissionType,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { eq } from 'drizzle-orm'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { boundWorkspacePermissionLockWaits } from '@/lib/workspaces/permissions/management-store'
import {
  acquireWorkspaceMembershipLocks,
  type SetWorkspaceMembershipResult,
  setWorkspaceMembershipTx,
  type WorkspaceMembershipLocks,
} from '@/lib/workspaces/permissions/membership-store'
import { WORKSPACE_RETIRED_MESSAGE } from '@/lib/workspaces/retirement/state'
import { loadAccessRequestMembership } from '@/ee/access-requests/lib/application/authorization'
import {
  accessRequestOperations,
  type AccessRequestPrincipal,
} from '@/ee/access-requests/lib/application/operations'
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'
import { isAccessRequestExpired } from '@/ee/access-requests/lib/filing'
import { presentAccessRequest, type StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import { isAccessRequestEnabled } from '@/ee/access-requests/lib/settings'
import type { WorkspaceMembershipTarget } from '@/ee/access-requests/lib/targets'
import type { AccessRequestPreview } from '@/ee/access-requests/lib/types'
import {
  loadWorkspaceScope,
  type WorkspaceScopeState,
} from '@/ee/access-requests/lib/workspace-scope'
import { assertWorkspaceAccessNotScimManaged } from '@/ee/scim/lib/managed-membership'

type MembershipPreview = Extract<AccessRequestPreview, { resolutionKind: 'workspace_membership' }>

/** What {@link lockMembershipRequest} took, for the apply in the same transaction. */
export interface MembershipRequestLocks {
  locks: WorkspaceMembershipLocks
  target: WorkspaceMembershipTarget
}

const SCOPE_UNAVAILABLE: Record<Exclude<WorkspaceScopeState, 'live'>, string> = {
  gone: 'The workspace was deleted.',
  retired: WORKSPACE_RETIRED_MESSAGE,
  member: 'A member workspace’s access belongs to its member.',
}

/**
 * Whether `actor` is party to the membership request: the person it adds, or the workspace admin
 * whose invitation filed it. Neither may resolve it. Only people file membership requests, so a
 * key is never party to one.
 */
function isPartyToRequest(row: StoredAccessRequest, actor: AccessRequestActor): boolean {
  return (
    actor.kind === 'user' &&
    (actor.userId === row.requesterId || actor.userId === row.filedByUserId)
  )
}

export function assertNotPartyToRequest(row: StoredAccessRequest, actor: AccessRequestActor) {
  if (isPartyToRequest(row, actor))
    throw new OrchestrationError(
      'forbidden',
      'Another organization admin must resolve a request you filed or that is for you'
    )
}

/**
 * The request as it stands: the workspace, whether the requester is still the organization member
 * it was filed for, and their current permission there. Inside a resolve these reads hold until
 * commit, because {@link lockMembershipRequest} serializes every writer of that access.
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
  const scope = await loadWorkspaceScope(executor, row.workspaceId, row.organizationId)
  const membership =
    scope.state === 'live'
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
  const directoryManagedReason = membership
    ? await directoryManagedRefusal(executor, row.organizationId, row.requesterId, row.workspaceId)
    : null
  const unavailableReason =
    row.status !== 'pending'
      ? 'This request has already been resolved.'
      : !enabled
        ? 'Access requests are turned off for this organization.'
        : isAccessRequestExpired(row)
          ? 'This request expired. Invite them again to send a new one.'
          : scope.state !== 'live'
            ? SCOPE_UNAVAILABLE[scope.state]
            : !membership
              ? 'They are no longer a member of this organization.'
              : membership.membershipId !== row.membershipId
                ? 'Their organization membership changed. Invite them again to send a new request.'
                : permissionSatisfies(currentPermission, target.permission)
                  ? 'They already have this access or more.'
                  : directoryManagedReason
                    ? directoryManagedReason
                    : isPartyToRequest(row, actor)
                      ? 'Another organization admin must resolve a request you filed or that is for you.'
                      : null
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        requestId: row.id,
        status: row.status,
        target,
        workspace: scope.state,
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
      workspaceNames: scope.name ? [scope.name] : [],
      truncated: false,
    },
    group: null,
    currentLimitCredits: null,
    newLimitCredits: null,
    membership: {
      workspace: { id: row.workspaceId, name: scope.name ?? request.targetLabel },
      requestedPermission: target.permission,
      currentPermission,
      appliedPermission: null,
    },
    fingerprint,
    canApply: !unavailableReason,
    unavailableReason,
  }
}

/** Why the directory owns the requester's access to the workspace, or null when it does not. */
async function directoryManagedRefusal(
  executor: DbOrTx,
  organizationId: string,
  userId: string,
  workspaceId: string
): Promise<string | null> {
  try {
    await assertWorkspaceAccessNotScimManaged({
      organizationId,
      userId,
      workspaceIds: [workspaceId],
      executor,
    })
    return null
  } catch (error) {
    if (error instanceof ForbiddenOperationError) return error.message
    throw error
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
 * Adds the requester to the workspace at the chosen permission, inside the resolve transaction
 * that took `locked`, and tells them they were added as an instant invitation does.
 */
export async function applyMembershipRequest(
  executor: DbTransaction,
  row: StoredAccessRequest,
  preview: MembershipPreview,
  locked: MembershipRequestLocks,
  chosen: PermissionType | undefined,
  source: {
    actor: AccessRequestActor
    principal: AccessRequestPrincipal
    request?: OrchestrationRequestContext
  }
): Promise<{ appliedPermission: PermissionType; result: SetWorkspaceMembershipResult }> {
  const appliedPermission = chooseAppliedPermission(preview, chosen)
  const { workspaceId } = locked.locks
  await boundWorkspacePermissionLockWaits(executor)
  const result = await setWorkspaceMembershipTx(executor, locked.locks, {
    workspaceId,
    organizationId: row.organizationId,
    userId: row.requesterId,
    role: appliedPermission,
    mode: 'set',
    actor: source.actor,
    audit: {
      operation: accessRequestOperations.resolve,
      principal: source.principal,
      request: source.request,
    },
    notify: {
      inviterName: row.filedByName ?? 'An organization admin',
      workspaceName: preview.membership.workspace.name,
    },
    fulfillsRequestId: row.id,
  })
  return { appliedPermission, result }
}

/**
 * The locks an apply needs, taken first in the resolve transaction: the workspace membership
 * advisory locks (invitation → organization mutation → billing identity → membership), then the
 * workspace row, and refuses access the directory owns. The resolve then takes the request row,
 * and the apply the member, workspace and permission rows. Archiving a workspace locks its row
 * before its requests, so holding the row ahead of the request row keeps the two from
 * deadlocking.
 */
export async function lockMembershipRequest(
  executor: DbTransaction,
  row: StoredAccessRequest,
  target: WorkspaceMembershipTarget
): Promise<MembershipRequestLocks | undefined> {
  if (!row.workspaceId) return undefined
  const locks = await acquireWorkspaceMembershipLocks(executor, {
    workspaceId: row.workspaceId,
    organizationId: row.organizationId,
    userId: row.requesterId,
  })
  await boundWorkspacePermissionLockWaits(executor)
  await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, row.workspaceId))
    .for('update')
  /** Refused as every other writer refuses access the directory owns, before the preview. */
  await assertWorkspaceAccessNotScimManaged({
    organizationId: row.organizationId,
    userId: row.requesterId,
    workspaceIds: [row.workspaceId],
    executor,
  })
  return { locks, target }
}
