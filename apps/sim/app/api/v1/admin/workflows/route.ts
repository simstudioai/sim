import { listAdminWorkflows } from '@/lib/admin/workflows/application'
import { adminV1ListWorkflowsContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListWorkflowsContract,
  operation: listAdminWorkflows.operation,
  useCase: listAdminWorkflows,
  errorPolicy: adminErrorPolicy('Failed to list workflows'),
  mapInput: ({ query }) => query,
})
