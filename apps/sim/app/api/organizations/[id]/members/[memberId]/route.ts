import { createLogger } from '@sim/logger'
import {
  removeOrganizationMemberContract,
  updateOrganizationMemberRoleContract,
} from '@/lib/api/contracts/organization'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { setActiveOrganizationForCurrentSession } from '@/lib/auth/active-organization'
import {
  removeOrganizationMember,
  updateOrganizationMember,
} from '@/lib/organizations/application/members'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { captureServerEvent } from '@/lib/posthog/server'

const logger = createLogger('OrganizationMemberAPI')

export const PUT = defineInternalJsonRoute({
  contract: updateOrganizationMemberRoleContract,
  auth: internalSessionAuth,
  operation: organizationOperations.updateMember,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing organization member administration behavior.',
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    userId: params.memberId,
    role: body.role,
  }),
  useCase: updateOrganizationMember,
  present: ({ member }, { principal }) => ({
    success: true,
    message: 'Member role updated successfully',
    data: { id: member.id, userId: member.userId, role: member.role, updatedBy: principal.userId },
  }),
  onSuccess: ({ principal, input }) => {
    captureServerEvent(
      principal.userId,
      'org_member_role_changed',
      { organization_id: input.organizationId, new_role: input.role },
      { groups: { organization: input.organizationId } }
    )
  },
})

export const DELETE = defineInternalJsonRoute({
  contract: removeOrganizationMemberContract,
  auth: internalSessionAuth,
  operation: organizationOperations.removeMember,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing organization member administration behavior.',
  }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, userId: params.memberId }),
  useCase: removeOrganizationMember,
  present: (result) => ({
    success: true,
    message:
      result.membershipType === 'external'
        ? 'External member removed successfully'
        : result.wasSelfRemoval
          ? 'You have left the organization'
          : 'Member removed successfully',
    data: {
      removedMemberId: result.target.userId,
      removedBy: result.removedBy,
      removedAt: result.removedAt,
      ...(result.membershipType === 'external'
        ? {
            membershipType: 'external',
            workspaceAccessRevoked: result.removal.workspaceAccessRevoked,
            permissionGroupsRevoked: result.removal.permissionGroupsRevoked,
            credentialMembershipsRevoked: result.removal.credentialMembershipsRevoked,
            pendingInvitationsCancelled: result.removal.pendingInvitationsCancelled,
          }
        : { seatReduction: result.seatReduction }),
    },
  }),
  async onSuccess({ principal, input, result }) {
    if (result.wasSelfRemoval) {
      try {
        await setActiveOrganizationForCurrentSession(null)
      } catch (error) {
        logger.warn('Failed to clear active organization after self-removal', {
          organizationId: input.organizationId,
          error,
        })
      }
    }
    captureServerEvent(
      principal.userId,
      'org_member_removed',
      { organization_id: input.organizationId, is_self_removal: result.wasSelfRemoval },
      { groups: { organization: input.organizationId } }
    )
  },
})
