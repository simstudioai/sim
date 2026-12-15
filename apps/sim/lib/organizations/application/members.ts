import { AuditAction, AuditResourceType } from '@sim/audit'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import {
  getOrganizationTransferCredentialDependencies,
  transferOrganizationOwnership,
  transferOwnershipAndLeave,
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
  reconcileSeatsAfterMemberRemoval,
  removeOrganizationMemberRecord,
  updateOrganizationMemberRecord,
} from '@/lib/organizations/member-manager'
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

/**
 * The owner hands the organization to another member and, when asked, leaves it in the same
 * transaction: if leaving is refused, ownership stays where it was.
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
  }>) {
    const { organizationId, newOwnerUserId } = input
    if (newOwnerUserId === context.userId)
      throw new OrchestrationError('validation', 'New owner must differ from current owner')
    const target = await findOrganizationMemberRecord(organizationId, newOwnerUserId)
    if (!target)
      throw new OrchestrationError(
        'validation',
        'Target user is not a member of this organization'
      )
    const newOwner = { email: target.userEmail, name: target.userName }
    const params = { organizationId, currentOwnerUserId: context.userId, newOwnerUserId }

    if (!input.alsoLeave) {
      const transfer = await transferOrganizationOwnership(params)
      if (!transfer.success) throw new Error(transfer.error ?? 'Failed to transfer ownership')
      return { transfer, newOwner, left: false as const }
    }

    const { transfer, billingActions, stoppedRuns } = await transferOwnershipAndLeave({
      ...params,
      ...(principal.kind === 'session' ? { spareSessionId: principal.sessionId } : {}),
    })
    deliverRunStops(stoppedRuns)
    const seatReduction = await reconcileSeatsAfterMemberRemoval(organizationId, context.userId)
    return { transfer, newOwner, left: true as const, billingActions, seatReduction }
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
    ...(result.left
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
              seatReduction: result.seatReduction,
            },
          },
        ]
      : []),
  ],
})
