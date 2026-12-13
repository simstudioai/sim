import {
  deleteAdminOrganization,
  getAdminOrganization,
  updateAdminOrganization,
} from '@/lib/admin/organizations/application'
import {
  adminV1DeleteOrganizationContract,
  adminV1GetOrganizationContract,
  adminV1UpdateOrganizationContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetOrganizationContract,
  operation: getAdminOrganization.operation,
  useCase: getAdminOrganization,
  errorPolicy: adminErrorPolicy('Failed to get organization'),
  mapInput: ({ params }) => ({ organizationId: params.id }),
})

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateOrganizationContract,
  operation: updateAdminOrganization.operation,
  useCase: updateAdminOrganization,
  errorPolicy: adminErrorPolicy('Failed to update organization'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
})

/**
 * Permanently deletes an organization once `confirmSlug` echoes its slug. Its workspaces are
 * detached first and survive; a live subscription refuses with 409.
 */
export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1DeleteOrganizationContract,
  operation: deleteAdminOrganization.operation,
  useCase: deleteAdminOrganization,
  errorPolicy: adminErrorPolicy('Failed to delete organization'),
  mapInput: ({ params, query }) => ({ organizationId: params.id, confirmSlug: query.confirmSlug }),
})
