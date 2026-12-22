import {
  getAdminOrganizationMember,
  removeAdminOrganizationMember,
  updateAdminOrganizationMember,
} from '@/lib/admin/organizations/members'
import {
  adminV1GetOrganizationMemberContract,
  adminV1RemoveOrganizationMemberContract,
  adminV1UpdateOrganizationMemberContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetOrganizationMemberContract,
  operation: getAdminOrganizationMember.operation,
  useCase: getAdminOrganizationMember,
  errorPolicy: adminErrorPolicy('Failed to get member'),
  mapInput: ({ params }) => ({ organizationId: params.id, memberId: params.memberId }),
})

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateOrganizationMemberContract,
  operation: updateAdminOrganizationMember.operation,
  useCase: updateAdminOrganizationMember,
  errorPolicy: adminErrorPolicy('Failed to update member'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    memberId: params.memberId,
    role: body.role,
  }),
})

/** Removes a member with the regular flow's billing logic unless `skipBillingLogic` is set. */
export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1RemoveOrganizationMemberContract,
  operation: removeAdminOrganizationMember.operation,
  useCase: removeAdminOrganizationMember,
  errorPolicy: adminErrorPolicy('Failed to remove member'),
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    memberId: params.memberId,
    skipBillingLogic: query.skipBillingLogic,
  }),
})
