import { reviewEnterpriseUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardEnterpriseReviewContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardEnterpriseReviewContract,
  operation: reviewEnterpriseUseCase.operation,
  useCase: reviewEnterpriseUseCase,
  errorPolicy: adminErrorPolicy('Failed to review Enterprise plan', { exposeUnclassified: true }),
  mapInput: ({ body }) => body,
})
