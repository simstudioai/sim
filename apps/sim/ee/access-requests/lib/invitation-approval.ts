import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { eq } from 'drizzle-orm'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import {
  resolveVerifiedUserAccessControlContext,
  resolveWorkspaceGroups,
} from '@/lib/permission-groups/resolve.server'

/**
 * How a group's `invitationApproval` applies to one person in one workspace. `groupRequires` is
 * their group there asking for approval; `isApprover` is them being an owner or admin of the
 * workspace's organization, who approve such requests and are exempt. Approval applies only to an
 * organization's shared workspaces: a member workspace's sharing stays under the group's ordinary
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
 * Reads {@link InvitationApproval} for `userId` in `workspaceId`. Pass the transaction's executor
 * to read it under the locks the caller holds.
 */
export async function readInvitationApproval(
  userId: string,
  workspaceId: string,
  options: { executor?: DbOrTx } = {}
): Promise<InvitationApproval> {
  const executor = options.executor ?? db
  const [row] = await executor
    .select({ organizationId: workspace.organizationId, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  const organizationId = row?.organizationId ?? null
  if (!organizationId) return { organizationId, groupRequires: false, isApprover: false }
  const isApprover = isOrgAdminRole(
    await readOrganizationRole(userId, organizationId, { executor })
  )
  if (row?.memberUserId) return { organizationId, groupRequires: false, isApprover }
  const { config } = await resolveVerifiedUserAccessControlContext(
    userId,
    workspaceId,
    organizationId,
    executor
  )
  return { organizationId, groupRequires: config?.invitationApproval === 'required', isApprover }
}

/**
 * Whether any group governing someone in the organization's shared workspace requires invitation
 * approval there. For an inviter who has left the organization, whose own group is gone.
 */
export async function workspaceRequiresInvitationApproval(
  workspaceId: string,
  executor: DbOrTx = db
): Promise<boolean> {
  const [row] = await executor
    .select({ organizationId: workspace.organizationId, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  if (!row?.organizationId || row.memberUserId) return false
  const groups = await resolveWorkspaceGroups(row.organizationId, workspaceId, executor)
  return groups.some((group) => group.config.invitationApproval === 'required')
}

/**
 * Whether an invitation needs approval changed between deciding how to send it and sending it, or
 * since it was sent. Sending it again takes the path the group now asks for.
 */
export class InvitationApprovalChangedError extends OrchestrationError {
  constructor() {
    super(
      'conflict',
      'Invitation approval for your permission group changed. Send the invitation again.'
    )
    this.name = 'InvitationApprovalChangedError'
  }
}
