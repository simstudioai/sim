import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import type { MemberSeatClass } from '@sim/db/schema'
import { isOrgAdminRole, isSearchOnlySeat } from '@sim/platform-authz/workspace'
import { getOrganizationTransferCredentialDependencies } from '@/lib/billing/organizations/membership'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { organizationOperations } from '@/lib/organizations/application/operations'
import {
  removeOrganizationMemberRecord,
  updateOrganizationMemberRecord,
} from '@/lib/organizations/member-manager'

export const updateOrganizationMember = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.updateMember,
  execute: ({
    principal,
    input,
    context,
  }: {
    principal: Principal
    input: {
      organizationId: string
      userId: string
      role?: 'member' | 'admin' | 'owner'
      seatClass?: MemberSeatClass
    }
    context: { userId: string }
  }) =>
    updateOrganizationMemberRecord({
      ...input,
      actorUserId: context.userId,
      auditActor: resolvePrincipalAuditAttribution(principal),
    }),
  projectAudit: ({ input, result }) => {
    const target = {
      targetUserId: input.userId,
      targetEmail: result.member.userEmail,
      targetName: result.member.userName,
    }
    return [
      ...(input.role
        ? [
            {
              action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
              resourceType: AuditResourceType.ORGANIZATION,
              resourceId: input.organizationId,
              description: `Changed role for member ${input.userId} to ${input.role}`,
              metadata: {
                ...target,
                changes: [{ field: 'role', from: result.previousRole, to: input.role }],
              },
            },
          ]
        : []),
      ...(result.seatClassChanged
        ? [
            {
              action: AuditAction.ORG_MEMBER_SEAT_CLASS_CHANGED,
              resourceType: AuditResourceType.ORGANIZATION,
              resourceId: input.organizationId,
              description: `Changed access for member ${input.userId} to ${isSearchOnlySeat(result.member.seatClass) ? 'Search-only' : 'Platform'}`,
              metadata: {
                ...target,
                changes: [
                  {
                    field: 'seatClass',
                    from: result.previousSeatClass,
                    to: result.member.seatClass,
                  },
                ],
              },
            },
          ]
        : []),
    ]
  },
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
      auditActor: resolvePrincipalAuditAttribution(principal),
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
