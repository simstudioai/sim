import { AuditAction, AuditResourceType } from '@sim/audit'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import {
  getOrganizationTransferCredentialDependencies,
  type RemoveMemberResult,
  removeUserFromOrganization,
  type TransferOwnershipResult,
  transferOrganizationOwnership,
} from '@/lib/billing/organizations/membership'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { organizationOperations } from '@/lib/organizations/application/operations'
import {
  removeOrganizationMemberRecord,
  updateOrganizationMemberRecord,
} from '@/lib/organizations/member-manager'
import { getUserTeamMembership } from '@/lib/organizations/membership-read'
import { findOrganizationMemberRecord } from '@/lib/organizations/queries'

export const updateOrganizationMember = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.updateMember,
  execute: ({
    input,
    context,
  }: {
    input: { organizationId: string; userId: string; role: 'member' | 'admin' | 'owner' }
    context: { userId: string }
  }) => updateOrganizationMemberRecord({ ...input, actorUserId: context.userId }),
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: `Changed role for member ${input.userId} to ${input.role}`,
    metadata: {
      targetUserId: input.userId,
      targetEmail: result.member.userEmail,
      targetName: result.member.userName,
      changes: [{ field: 'role', from: result.previousRole, to: input.role }],
    },
  }),
})

export const removeOrganizationMember = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.removeMember,
  authorizeResource: ({ input, context }) => {
    if (!isOrgAdminRole(context.role) && input.userId !== context.userId)
      throw new ForbiddenOperationError(
        'ORGANIZATION_ADMIN_REQUIRED',
        'Forbidden - Insufficient permissions'
      )
  },
  async execute({
    input,
    context,
    principal,
  }: OrganizationUseCaseContext<{ organizationId: string; userId: string }>) {
    const result = await removeOrganizationMemberRecord({
      ...input,
      actorUserId: context.userId,
      ...(principal.kind === 'session' && input.userId === principal.userId
        ? { spareSessionId: principal.sessionId }
        : {}),
    })
    return {
      ...result,
      removedBy: context.userId,
      removedAt: new Date().toISOString(),
      wasSelfRemoval: input.userId === context.userId,
    }
  },
  projectAudit: ({ input, result }) => ({
    action: AuditAction.ORG_MEMBER_REMOVED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: input.organizationId,
    description: result.wasSelfRemoval
      ? 'Left the organization'
      : `Removed member ${input.userId} from organization`,
    metadata: {
      targetUserId: input.userId,
      targetEmail: result.target.userEmail,
      targetName: result.target.userName,
      ...(result.membershipType === 'external'
        ? { membershipType: 'external', ...result.removal }
        : { wasSelfRemoval: result.wasSelfRemoval, seatReduction: result.seatReduction }),
    },
  }),
})

/**
 * Identity-bound credentials the target user owns in this organization's workspaces: the set that
 * stops working when their workspace access is revoked. Administrators preview removing anyone;
 * members preview leaving.
 */
export const previewOrganizationMemberRemoval = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.previewMemberRemoval,
  authorizeResource: ({ input, context }) => {
    if (!isOrgAdminRole(context.role) && input.userId !== context.userId)
      throw new ForbiddenOperationError(
        'ORGANIZATION_ADMIN_REQUIRED',
        'Forbidden - Admin access required'
      )
  },
  execute: async ({
    input,
  }: OrganizationUseCaseContext<{ organizationId: string; userId: string }>) => ({
    credentials: await getOrganizationTransferCredentialDependencies(
      input.userId,
      input.organizationId
    ),
  }),
})

interface TransferOrganizationOwnerResult {
  transfer: TransferOwnershipResult
  newOwner: { email: string; name: string }
  /** Whether the previous owner left the organization after handing it over. */
  left: boolean
  /** Why leaving failed after the transfer committed, which then stands on its own. */
  leaveError?: string
  leaveBillingActions?: RemoveMemberResult['billingActions']
}

/**
 * The owner hands the organization to another member and, when asked, leaves it. The transfer
 * commits first and stands on its own: if leaving then fails (or policy keeps the previous owner,
 * now an admin), the result says so through `leaveError` rather than undoing the transfer.
 */
export const transferOrganizationOwner = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.transferOwnership,
  authorizeResource: ({ context }) => {
    if (context.role !== 'owner')
      throw new OrchestrationError('forbidden', 'Only the current owner can transfer ownership')
  },
  async execute({
    input,
    context,
    principal,
  }: OrganizationUseCaseContext<{
    organizationId: string
    newOwnerUserId: string
    alsoLeave: boolean
  }>): Promise<TransferOrganizationOwnerResult> {
    const { organizationId, newOwnerUserId } = input
    if (newOwnerUserId === context.userId)
      throw new OrchestrationError('validation', 'New owner must differ from current owner')
    const target = await findOrganizationMemberRecord(organizationId, newOwnerUserId)
    if (!target)
      throw new OrchestrationError(
        'validation',
        'Target user is not a member of this organization'
      )

    const transfer = await transferOrganizationOwnership({
      organizationId,
      currentOwnerUserId: context.userId,
      newOwnerUserId,
    })
    if (!transfer.success) throw new Error(transfer.error ?? 'Failed to transfer ownership')
    const newOwner = { email: target.userEmail, name: target.userName }
    if (!input.alsoLeave) return { transfer, newOwner, left: false }

    const self = await getUserTeamMembership(context.userId)
    if (self?.organizationId !== organizationId) return { transfer, newOwner, left: true }
    const removal = await removeUserFromOrganization({
      userId: context.userId,
      organizationId,
      memberId: self.memberId,
      actor: { type: 'user', userId: context.userId },
      actorUserId: context.userId,
      ...(principal.kind === 'session' ? { spareSessionId: principal.sessionId } : {}),
    })
    deliverRunStops(removal.stoppedRuns)
    if (!removal.success)
      return {
        transfer,
        newOwner,
        left: false,
        leaveError: removal.error ?? 'Failed to leave after transfer',
      }
    return { transfer, newOwner, left: true, leaveBillingActions: removal.billingActions }
  },
  projectAudit: ({ input, context, result }) => [
    {
      action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: input.organizationId,
      description: `Transferred ownership to ${result.newOwner.email}`,
      metadata: {
        targetUserId: input.newOwnerUserId,
        targetEmail: result.newOwner.email,
        targetName: result.newOwner.name,
        workspacesReassigned: result.transfer.workspacesReassigned,
        billedAccountReassigned: result.transfer.billedAccountReassigned,
        overageMigrated: result.transfer.overageMigrated,
        billingBlockInherited: result.transfer.billingBlockInherited,
      },
    },
    ...(result.left && result.leaveBillingActions
      ? [
          {
            action: AuditAction.ORG_MEMBER_REMOVED,
            resourceType: AuditResourceType.ORGANIZATION,
            resourceId: input.organizationId,
            description: 'Left the organization after transferring ownership',
            metadata: {
              targetUserId: context.userId,
              wasSelfRemoval: true,
              followedOwnershipTransfer: true,
            },
          },
        ]
      : []),
  ],
})
