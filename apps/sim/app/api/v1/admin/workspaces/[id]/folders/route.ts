import { listAdminWorkspaceFolders } from '@/lib/admin/workspaces/application'
import { adminV1ListWorkspaceFoldersContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListWorkspaceFoldersContract,
  operation: listAdminWorkspaceFolders.operation,
  useCase: listAdminWorkspaceFolders,
  errorPolicy: adminErrorPolicy('Failed to list folders'),
  mapInput: ({ params, query }) => ({ workspaceId: params.id, ...query }),
})
