import { listAdminWorkspaces } from '@/lib/admin/workspaces/application'
import { adminV1ListWorkspacesContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListWorkspacesContract,
  operation: listAdminWorkspaces.operation,
  useCase: listAdminWorkspaces,
  errorPolicy: adminErrorPolicy('Failed to list workspaces'),
  mapInput: ({ query }) => query,
})
