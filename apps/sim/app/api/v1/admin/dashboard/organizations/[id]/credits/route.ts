import { grantOrganizationBalanceUseCase } from '@/lib/admin/dashboard-balance-grants'
import { adminDashboardGrantBalanceContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardGrantBalanceContract,
  operation: grantOrganizationBalanceUseCase.operation,
  useCase: grantOrganizationBalanceUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to grant prepaid balance'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
})
