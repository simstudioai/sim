import { retryInvitationOperationJobUseCase } from '@/lib/admin/dashboard-invitations'
import { adminDashboardRetryInvitationOperationJobContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryInvitationOperationJobContract,
  operation: retryInvitationOperationJobUseCase.operation,
  useCase: retryInvitationOperationJobUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to retry invitation operation job'),
  mapInput: ({ params }) => ({
    organizationId: params.id,
    operationId: params.operationId,
    jobId: params.jobId,
  }),
})
