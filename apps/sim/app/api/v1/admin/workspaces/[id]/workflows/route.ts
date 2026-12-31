import {
  deleteAdminWorkspaceWorkflows,
  listAdminWorkspaceWorkflows,
} from '@/lib/admin/workspaces/application'
import {
  adminV1DeleteWorkspaceWorkflowsContract,
  adminV1ListWorkspaceWorkflowsContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListWorkspaceWorkflowsContract,
  operation: listAdminWorkspaceWorkflows.operation,
  useCase: listAdminWorkspaceWorkflows,
  errorPolicy: adminErrorPolicy('Failed to list workflows'),
  mapInput: ({ params, query }) => ({ workspaceId: params.id, ...query }),
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1DeleteWorkspaceWorkflowsContract,
  operation: deleteAdminWorkspaceWorkflows.operation,
  useCase: deleteAdminWorkspaceWorkflows,
  errorPolicy: adminErrorPolicy('Failed to delete workflows'),
  mapInput: ({ params }) => ({ workspaceId: params.id }),
})
