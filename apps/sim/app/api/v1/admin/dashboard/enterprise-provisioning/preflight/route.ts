import { getEnterprisePreflightUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardEnterprisePreflightContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardEnterprisePreflightContract,
  operation: getEnterprisePreflightUseCase.operation,
  useCase: getEnterprisePreflightUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to prepare Enterprise issuance'),
  mapInput: ({ query }) => query,
})
