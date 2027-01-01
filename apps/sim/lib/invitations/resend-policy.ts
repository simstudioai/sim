import {
  InvitationApprovalChangedError,
  invitationNeedsApproval,
  INVITER_NEEDS_APPROVAL_MESSAGE,
} from '@/lib/access-requests/invitation-approval'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { acquireUserBillingIdentityLock } from '@/lib/billing/organizations/identity-lock'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isEnterprise, isTeam } from '@/lib/billing/plan-helpers'
import { hasUsableSubscriptionStatus } from '@/lib/billing/subscriptions/utils'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import {
  type InvitationWithGrants,
  requireInvitationResendAuthority,
  resolveInvitationAdmissionOrganizationId,
} from '@/lib/invitations/core'
import { WorkspaceInvitationError } from '@/lib/invitations/workspace-invitations'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { validateInvitationsAllowed } from '@/lib/permission-groups/permission-check'
import { getWorkspaceWithOwner, type WorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'
import { getWorkspaceInvitePolicy, WORKSPACE_MODE } from '@/lib/workspaces/policy'

/**
 * Revalidates resend policy on the mutation connection. Invitation/workspace locks
 * precede organization and billing-identity locks; permission-group locks are leaves.
 */
export async function lockInvitationResendPolicy(
  tx: DbTransaction,
  invitation: InvitationWithGrants,
  actorUserId: string,
  actorHoldsGrants: boolean,
  assertedOrganizationId?: string
): Promise<void> {
  const targets: Array<{ workspace: WorkspaceWithOwner; senderHoldsGrants: boolean }> = []
  for (const grant of invitation.grants) {
    const workspace = await getWorkspaceWithOwner(grant.workspaceId, { executor: tx })
    if (!workspace)
      throw new OrchestrationError(
        'conflict',
        'Invitation references a workspace that no longer exists'
      )
    targets.push({ workspace, senderHoldsGrants: grant.senderHoldsGrants })
  }
  const workspaces = targets.map((target) => target.workspace)
  const organizationIds = [
    ...new Set([
      ...(invitation.organizationId ? [invitation.organizationId] : []),
      ...workspaces.flatMap((workspace) =>
        workspace.organizationId ? [workspace.organizationId] : []
      ),
    ]),
  ].sort()
  for (const organizationId of organizationIds)
    await acquireOrganizationMutationLock(tx, organizationId)
  const billedUserIds = [
    ...new Set(
      workspaces
        .filter((workspace) => workspace.workspaceMode !== WORKSPACE_MODE.ORGANIZATION)
        .map((workspace) => workspace.billedAccountUserId)
    ),
  ].sort()
  for (const userId of billedUserIds) await acquireUserBillingIdentityLock(tx, userId)
  await requireInvitationResendAuthority(tx, invitation, actorUserId, assertedOrganizationId)
  for (const organizationId of organizationIds)
    await acquirePermissionGroupOrgLock(tx, organizationId)

  /** permission-group-enforced: invitations.send — fresh transaction reads bypass request-scoped config caches. */
  const admissionOrganizationId = await resolveInvitationAdmissionOrganizationId(invitation, tx)
  if (admissionOrganizationId)
    await validateInvitationsAllowed(
      actorUserId,
      actorHoldsGrants,
      { organizationId: admissionOrganizationId },
      tx
    )
  for (const { workspace, senderHoldsGrants } of targets) {
    await validateInvitationsAllowed(
      actorUserId,
      actorHoldsGrants,
      { workspaceId: workspace.id },
      tx
    )
    /**
     * Acceptance honours an invitation by its inviter's approval, whoever resends it, so resending
     * checks the same: an invitation its inviter could no longer send unapproved is not sent again.
     */
    if (
      await invitationNeedsApproval(invitation.inviterId, workspace.id, {
        holdsGrants: senderHoldsGrants,
        executor: tx,
      })
    )
      throw new InvitationApprovalChangedError(INVITER_NEEDS_APPROVAL_MESSAGE)
    const policy = await getWorkspaceInvitePolicy(workspace, tx)
    if (!policy.allowed)
      throw new WorkspaceInvitationError({
        status: 403,
        message: policy.reason ?? 'Invites are no longer allowed on this workspace',
        upgradeRequired: policy.upgradeRequired,
      })
  }
  if (
    isBillingEnabled &&
    invitation.kind === 'organization' &&
    !workspaces.length &&
    invitation.organizationId
  ) {
    const subscription = await getOrganizationSubscription(invitation.organizationId, {
      executor: tx,
      onError: 'throw',
    })
    if (
      !subscription ||
      !hasUsableSubscriptionStatus(subscription.status) ||
      (!isTeam(subscription.plan) && !isEnterprise(subscription.plan))
    )
      throw new WorkspaceInvitationError({
        status: 403,
        message: 'Invites are no longer allowed on this organization',
        upgradeRequired: true,
      })
  }
}
