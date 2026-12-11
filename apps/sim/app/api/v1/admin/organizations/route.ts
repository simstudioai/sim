import {
  createAdminOrganization,
  listAdminOrganizations,
} from '@/lib/admin/organizations/application'
import {
  adminV1CreateOrganizationContract,
  adminV1ListOrganizationsContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListOrganizationsContract,
  operation: listAdminOrganizations.operation,
  useCase: listAdminOrganizations,
  errorPolicy: adminErrorPolicy('Failed to list organizations'),
  mapInput: ({ query }) => query,
})

/**
 * Creates the organization and its owner membership, and nothing else; see
 * `adminV1CreateOrganizationContract` for why no workspace is attached here.
 */
export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1CreateOrganizationContract,
  operation: createAdminOrganization.operation,
  useCase: createAdminOrganization,
  errorPolicy: adminErrorPolicy('Failed to create organization'),
  mapInput: ({ body }) => body,
})
