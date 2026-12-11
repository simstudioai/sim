import { getAdminWorkspace } from '@/lib/admin/workspaces/application'
import { adminV1GetWorkspaceContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetWorkspaceContract,
  operation: getAdminWorkspace.operation,
  useCase: getAdminWorkspace,
  errorPolicy: adminErrorPolicy('Failed to get workspace'),
  mapInput: ({ params }) => ({ workspaceId: params.id }),
})
