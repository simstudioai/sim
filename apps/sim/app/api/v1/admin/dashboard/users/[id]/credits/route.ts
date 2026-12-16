import { grantUserBalanceUseCase } from '@/lib/admin/dashboard-balance-grants'
import { adminDashboardGrantUserBalanceContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardGrantUserBalanceContract,
  operation: grantUserBalanceUseCase.operation,
  useCase: grantUserBalanceUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to grant prepaid balance'),
  mapInput: ({ params, body }) => ({ userId: params.id, ...body }),
})
