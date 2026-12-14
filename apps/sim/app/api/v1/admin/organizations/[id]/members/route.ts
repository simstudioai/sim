import {
  addAdminOrganizationMember,
  listAdminOrganizationMembers,
} from '@/lib/admin/organizations/members'
import {
  adminV1AddOrganizationMemberContract,
  adminV1ListOrganizationMembersContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListOrganizationMembersContract,
  operation: listAdminOrganizationMembers.operation,
  useCase: listAdminOrganizationMembers,
  errorPolicy: adminErrorPolicy('Failed to list organization members'),
  mapInput: ({ params, query }) => ({ organizationId: params.id, ...query }),
})

/**
 * Adds a user with the invitation flow's billing logic: Enterprise enforces its fixed seat cap,
 * Team grows its subscription afterwards. An existing member of this organization has their role
 * updated instead.
 */
export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1AddOrganizationMemberContract,
  operation: addAdminOrganizationMember.operation,
  useCase: addAdminOrganizationMember,
  errorPolicy: adminErrorPolicy('Failed to add organization member'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
})
