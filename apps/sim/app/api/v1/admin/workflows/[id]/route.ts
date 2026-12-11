import { deleteAdminWorkflow, getAdminWorkflow } from '@/lib/admin/workflows/application'
import {
  adminV1DeleteWorkflowContract,
  adminV1GetWorkflowContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetWorkflowContract,
  operation: getAdminWorkflow.operation,
  useCase: getAdminWorkflow,
  errorPolicy: adminErrorPolicy('Failed to get workflow'),
  mapInput: ({ params }) => ({ workflowId: params.id }),
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1DeleteWorkflowContract,
  operation: deleteAdminWorkflow.operation,
  useCase: deleteAdminWorkflow,
  errorPolicy: adminErrorPolicy('Failed to delete workflow'),
  mapInput: ({ params }) => ({ workflowId: params.id }),
})
