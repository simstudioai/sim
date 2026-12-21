import { retryEnterpriseUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardRetryEnterpriseContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryEnterpriseContract,
  operation: retryEnterpriseUseCase.operation,
  useCase: retryEnterpriseUseCase,
  errorPolicy: adminErrorPolicy('Failed to retry Enterprise provisioning'),
  mapInput: ({ params }) => ({ provisioningId: params.id }),
})
