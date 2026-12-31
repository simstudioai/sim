import { listAdminWorkflowVersions } from '@/lib/admin/workflows/application'
import { adminV1ListWorkflowVersionsContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListWorkflowVersionsContract,
  operation: listAdminWorkflowVersions.operation,
  useCase: listAdminWorkflowVersions,
  errorPolicy: adminErrorPolicy('Failed to list deployment versions'),
  mapInput: ({ params }) => ({ workflowId: params.id }),
})
