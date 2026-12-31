import { retryMemberFollowUpJobUseCase } from '@/lib/admin/dashboard-members'
import { adminDashboardRetryMemberFollowUpJobContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryMemberFollowUpJobContract,
  operation: retryMemberFollowUpJobUseCase.operation,
  useCase: retryMemberFollowUpJobUseCase,
  errorPolicy: adminDashboardErrorPolicy('Could not retry member-operation follow-up job'),
  mapInput: ({ params }) => ({
    organizationId: params.id,
    operationId: params.operationId,
    jobId: params.jobId,
  }),
})
