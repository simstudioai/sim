import { retryWorkspaceMoveFollowUpJobUseCase } from '@/lib/admin/dashboard-workspace-moves'
import { adminDashboardRetryWorkspaceMoveFollowUpContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryWorkspaceMoveFollowUpContract,
  operation: retryWorkspaceMoveFollowUpJobUseCase.operation,
  useCase: retryWorkspaceMoveFollowUpJobUseCase,
  errorPolicy: adminErrorPolicy('Could not retry the workspace-move follow-up job', {
    exposeUnclassified: true,
  }),
  mapInput: ({ params, body }) => ({
    workspaceId: params.id,
    destinationOrganizationId: body.destinationOrganizationId,
    expectedOwnerId: body.expectedOwnerId,
    operationId: params.operationId,
    jobId: params.jobId,
  }),
})
