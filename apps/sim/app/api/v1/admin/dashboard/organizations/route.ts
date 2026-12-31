import { listDashboardOrganizationsUseCase } from '@/lib/admin/dashboard-organization-settings'
import { adminDashboardListOrganizationsContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardListOrganizationsContract,
  operation: listDashboardOrganizationsUseCase.operation,
  useCase: listDashboardOrganizationsUseCase,
  errorPolicy: adminErrorPolicy('Failed to list organizations'),
  mapInput: ({ query }) => query,
})
