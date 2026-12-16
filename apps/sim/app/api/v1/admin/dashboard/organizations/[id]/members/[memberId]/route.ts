import { adminMutated } from '@/lib/admin/operation'
import {
  removeAdminOrganizationMember,
  updateAdminOrganizationMember,
} from '@/lib/admin/organizations/members'
import {
  adminDashboardRemoveMemberContract,
  adminDashboardUpdateMemberContract,
} from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardUpdateMemberContract,
  operation: updateAdminOrganizationMember.operation,
  useCase: updateAdminOrganizationMember,
  errorPolicy: adminDashboardErrorPolicy('Failed to update member'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    memberId: params.memberId,
    ...body,
  }),
  present: () => adminMutated,
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRemoveMemberContract,
  operation: removeAdminOrganizationMember.operation,
  useCase: removeAdminOrganizationMember,
  errorPolicy: adminDashboardErrorPolicy('Failed to remove member'),
  mapInput: ({ params }) => ({ organizationId: params.id, memberId: params.memberId }),
  present: () => adminMutated,
})
