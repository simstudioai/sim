import { deployAdminWorkflow, undeployAdminWorkflow } from '@/lib/admin/workflows/deploy'
import {
  adminV1DeployWorkflowContract,
  adminV1UndeployWorkflowContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const maxDuration = 120

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1DeployWorkflowContract,
  operation: deployAdminWorkflow.operation,
  useCase: deployAdminWorkflow,
  errorPolicy: adminErrorPolicy('Failed to deploy workflow'),
  mapInput: ({ params }) => ({ workflowId: params.id }),
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UndeployWorkflowContract,
  operation: undeployAdminWorkflow.operation,
  useCase: undeployAdminWorkflow,
  errorPolicy: adminErrorPolicy('Failed to undeploy workflow'),
  mapInput: ({ params }) => ({ workflowId: params.id }),
})
