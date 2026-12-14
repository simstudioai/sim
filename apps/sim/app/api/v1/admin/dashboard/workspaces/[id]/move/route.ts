import { moveWorkspaceUseCase } from '@/lib/admin/dashboard-workspace-moves'
import { adminDashboardWorkspaceMoveContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardWorkspaceMoveContract,
  operation: moveWorkspaceUseCase.operation,
  useCase: moveWorkspaceUseCase,
  errorPolicy: adminErrorPolicy('Failed to move workspace'),
  mapInput: ({ params, body }) => ({
    workspaceId: params.id,
    destinationOrganizationId: body.destinationOrganizationId,
    expectedOwnerId: body.expectedOwnerId,
    operationId: body.operationId,
  }),
})
