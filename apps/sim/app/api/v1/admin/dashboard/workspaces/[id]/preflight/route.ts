import { getWorkspaceMovePreflightUseCase } from '@/lib/admin/dashboard-workspace-moves'
import { adminDashboardWorkspacePreflightContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardWorkspacePreflightContract,
  operation: getWorkspaceMovePreflightUseCase.operation,
  useCase: getWorkspaceMovePreflightUseCase,
  errorPolicy: adminErrorPolicy('Failed to build workspace move preflight'),
  mapInput: ({ params, query }) => ({
    workspaceId: params.id,
    destinationOrganizationId: query.destinationOrganizationId,
  }),
})
