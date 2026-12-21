import { retryEnterpriseFollowUpJobUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardRetryEnterpriseFollowUpJobContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryEnterpriseFollowUpJobContract,
  operation: retryEnterpriseFollowUpJobUseCase.operation,
  useCase: retryEnterpriseFollowUpJobUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to retry Enterprise follow-up job'),
  mapInput: ({ params }) => ({ provisioningId: params.id, stepId: params.jobId }),
})
