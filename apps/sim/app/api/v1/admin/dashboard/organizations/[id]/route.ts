import { getDashboardOrganizationUseCase } from '@/lib/admin/dashboard-organization-settings'
import { adminMutated } from '@/lib/admin/operation'
import { updateAdminOrganization } from '@/lib/admin/organizations/application'
import {
  adminDashboardGetOrganizationContract,
  adminDashboardRenameOrganizationContract,
} from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardGetOrganizationContract,
  operation: getDashboardOrganizationUseCase.operation,
  useCase: getDashboardOrganizationUseCase,
  errorPolicy: adminErrorPolicy('Failed to get organization'),
  mapInput: ({ params, query }) => ({ organizationId: params.id, pagination: query }),
})

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRenameOrganizationContract,
  operation: updateAdminOrganization.operation,
  useCase: updateAdminOrganization,
  errorPolicy: adminDashboardErrorPolicy('Failed to rename organization'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, name: body.name }),
  present: () => adminMutated,
})
