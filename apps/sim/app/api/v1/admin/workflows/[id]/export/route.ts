import { exportAdminWorkflow } from '@/lib/admin/workflows/export'
import { adminV1ExportWorkflowContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ExportWorkflowContract,
  operation: exportAdminWorkflow.operation,
  useCase: exportAdminWorkflow,
  headSafe: false,
  errorPolicy: adminErrorPolicy('Failed to export workflow'),
  mapInput: ({ params }) => ({ workflowId: params.id }),
})
