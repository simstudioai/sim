import { listDashboardUsersUseCase } from '@/lib/admin/dashboard-users'
import { adminDashboardListUsersContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardListUsersContract,
  operation: listDashboardUsersUseCase.operation,
  useCase: listDashboardUsersUseCase,
  errorPolicy: adminErrorPolicy('Failed to list users'),
  mapInput: ({ query }) => query,
})
