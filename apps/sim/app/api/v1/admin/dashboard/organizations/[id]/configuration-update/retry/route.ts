import { retryConfigurationUpdateUseCase } from '@/lib/admin/dashboard-enterprise-plan'
import { adminDashboardRetryConfigurationUpdateContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryConfigurationUpdateContract,
  operation: retryConfigurationUpdateUseCase.operation,
  useCase: retryConfigurationUpdateUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to retry configuration update'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, operationId: body.operationId }),
})
