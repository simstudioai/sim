import { getWorkspaceMoveOperationUseCase } from '@/lib/admin/dashboard-workspace-moves'
import { adminDashboardWorkspaceMoveOperationContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardWorkspaceMoveOperationContract,
  operation: getWorkspaceMoveOperationUseCase.operation,
  useCase: getWorkspaceMoveOperationUseCase,
  headSafe: false,
  errorPolicy: adminErrorPolicy('Could not load the workspace-move operation', {
    exposeUnclassified: true,
  }),
  mapInput: ({ params, query }) => ({
    workspaceId: params.id,
    destinationOrganizationId: query.destinationOrganizationId,
    expectedOwnerId: query.expectedOwnerId,
    operationId: params.operationId,
  }),
})
