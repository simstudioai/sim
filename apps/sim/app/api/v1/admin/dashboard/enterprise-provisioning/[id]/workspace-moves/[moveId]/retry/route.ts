import { retryEnterpriseWorkspaceMoveUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardRetryEnterpriseWorkspaceMoveContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryEnterpriseWorkspaceMoveContract,
  operation: retryEnterpriseWorkspaceMoveUseCase.operation,
  useCase: retryEnterpriseWorkspaceMoveUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to retry Enterprise workspace move'),
  mapInput: ({ params }) => ({ provisioningId: params.id, stepId: params.moveId }),
})
