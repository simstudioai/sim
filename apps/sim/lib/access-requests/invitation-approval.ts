import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { isOrgAdminRole, resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { compareStrings } from '@sim/utils/string'
import { eq, inArray } from 'drizzle-orm'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { lockOrganizationMemberRows } from '@/lib/organizations/members/locks'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import {
  isOrganizationPermissionRegimeActive,
  resolveVerifiedUserAccessControlContext,
  resolveWorkspaceGroup,
} from '@/lib/permission-groups/resolve.server'

/**
 * How a group's `invitationApproval` applies to one person in one workspace. `groupRequires` is
 * their group there asking for approval; `isApprover` is them being an owner or admin of the
 * workspace's organization acting as themselves, who approve such requests and are exempt. A Chat
 * turn that stands in for an admin is held to the group, as it is for every other restriction.
 * Approval applies only to an organization's shared workspaces: a member workspace's sharing stays under the group's ordinary
 * invitation setting, and a workspace outside an organization has no one to approve.
 */
export interface InvitationApproval {
  organizationId: string | null
  groupRequires: boolean
  isApprover: boolean
}

/** Whether adding someone to the workspace on this person's say needs an organization admin. */
export function needsInvitationApproval(approval: InvitationApproval): boolean {
  return approval.groupRequires && !approval.isApprover
}

/**
 * Reads {@link InvitationApproval} for `userId` in `workspaceId`. `holdsGrants` says whether they
 * act as themselves (`principalHoldsGrants`); only then can they be an approver. Pass the
 * transaction's executor to read it under the locks the caller holds.
 */
export async function readInvitationApproval(
  userId: string,
  workspaceId: string,
  options: { holdsGrants: boolean; executor?: DbOrTx }
): Promise<InvitationApproval> {
  const executor = options.executor ?? db
  const [row] = await executor
    .select({ organizationId: workspace.organizationId, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  const organizationId = row?.organizationId ?? null
  if (!organizationId) return { organizationId, groupRequires: false, isApprover: false }
  const isApprover =
    options.holdsGrants &&
    isOrgAdminRole(await readOrganizationRole(userId, organizationId, { executor }))
  if (row?.memberUserId) return { organizationId, groupRequires: false, isApprover }
  const { config } = await resolveVerifiedUserAccessControlContext(
    userId,
    workspaceId,
    organizationId,
    /** `invitationApproval` is a preference, which no grant lifts. */
    { grants: false },
    executor
  )
  return { organizationId, groupRequires: config?.invitationApproval === 'required', isApprover }
}

/**
 * Whether an invitation from `inviterId` can add someone to the workspace only with an organization
 * admin's approval: their group there requires it and they do not approve, or they have since left
 * the organization, hold no Admin standing in the workspace, and a group governing the workspace
 * requires it. Acceptance honours an invitation by this rule, and resending it checks the same one.
 * `holdsGrants` is whether whoever added the grant, or is adding it, acted as themselves (its
 * `senderHoldsGrants`); pass `approval` instead when it is already read in the same transaction.
 */
export async function invitationNeedsApproval(
  inviterId: string,
  workspaceId: string,
  options: { executor?: DbOrTx } & ({ holdsGrants: boolean } | { approval: InvitationApproval })
): Promise<boolean> {
  const executor = options.executor ?? db
  const approval =
    'approval' in options
      ? options.approval
      : await readInvitationApproval(inviterId, workspaceId, {
          holdsGrants: options.holdsGrants,
          executor,
        })
  if (needsInvitationApproval(approval)) return true
  const { organizationId } = approval
  if (!organizationId || approval.isApprover) return false
  /**
   * The group governing them now is the workspace's; `invitationApproval` is never lifted by a
   * grant.
   */
  if (await readOrganizationRole(inviterId, organizationId, { executor })) return false
  if (
    (await resolveEffectiveWorkspacePermission(
      inviterId,
      workspaceId,
      organizationId,
      executor
    )) === 'admin'
  )
    return false
  return workspaceRequiresInvitationApproval(workspaceId, executor)
}

/**
 * Takes the permission-group lock of each organization owning `workspaceIds`, so the approval
 * read that follows holds until commit: no group can start or stop requiring approval in between.
 *
 * Lock order, the same in every writer that reads approval (sending and resending invitations,
 * filing a membership request, accepting an invitation, editing a pending invitation's grants, the
 * role editor): advisory locks first (invitation and workspace keys, then organization mutation,
 * billing identity and membership), then rows (organization `member` rows, the workspace, then
 * `permissions`), and this lock last. It is a leaf advisory lock: after it a caller takes only rows
 * whose other writers it is already serialized with, by the organization mutation lock, the
 * workspace's invitation key, or the workspace row: the workspace row itself (acceptance's filing
 * takes it FOR SHARE), the inviter's and invitee's `permissions` rows in that workspace, and the
 * organization's `permission_access_request` rows that filing reads and writes. Taking it ahead of
 * a `member` row would deadlock against an invitation write by the same person in another
 * workspace.
 */
export async function lockInvitationApprovalGroups(
  tx: DbTransaction,
  workspaceIds: readonly string[],
  /** Membership rows a later step locks, taken here first so they precede the group lock. */
  members?: { organizationId: string; userIds: readonly string[] }
): Promise<void> {
  if (members) await lockOrganizationMemberRows(tx, members.organizationId, members.userIds)
  if (workspaceIds.length === 0) return
  const rows = await tx
    .selectDistinct({ organizationId: workspace.organizationId })
    .from(workspace)
    .where(inArray(workspace.id, [...workspaceIds]))
  const organizationIds = rows
    .flatMap((row) => (row.organizationId ? [row.organizationId] : []))
    .sort(compareStrings)
  for (const organizationId of organizationIds)
    await acquirePermissionGroupOrgLock(tx, organizationId)
}

/**
 * Whether the group governing the organization's shared workspace requires invitation approval
 * there, which no grant lifts. For an inviter who has left the organization.
 */
async function workspaceRequiresInvitationApproval(
  workspaceId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  const [row] = await executor
    .select({ organizationId: workspace.organizationId, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  if (!row?.organizationId || row.memberUserId) return false
  if (!(await isOrganizationPermissionRegimeActive(row.organizationId, executor))) return false
  const group = await resolveWorkspaceGroup(row.organizationId, workspaceId, executor)
  return group?.config.invitationApproval === 'required'
}

/**
 * Whether an invitation needs approval changed between deciding how to send it and sending it, or
 * since it was sent. Sending it again takes the path the group now asks for.
 */
export class InvitationApprovalChangedError extends OrchestrationError {
  constructor(
    message = 'Invitation approval for your permission group changed. Send the invitation again.'
  ) {
    super('conflict', message)
    this.name = 'InvitationApprovalChangedError'
  }
}

/**
 * Resending cannot help when it is the original inviter who now needs approval, and a new
 * invitation is refused while this one is pending.
 */
export const INVITER_NEEDS_APPROVAL_MESSAGE =
  "This invitation's inviter now needs approval for this workspace. Cancel it, or ask an organization admin to, then invite them again."
