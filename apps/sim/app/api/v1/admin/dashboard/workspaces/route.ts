import { searchWorkspacesUseCase } from '@/lib/admin/dashboard-workspace-moves'
import { adminDashboardWorkspaceSearchContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardWorkspaceSearchContract,
  operation: searchWorkspacesUseCase.operation,
  useCase: searchWorkspacesUseCase,
  errorPolicy: adminErrorPolicy('Failed to search workspaces'),
  mapInput: ({ query }) => query,
})
