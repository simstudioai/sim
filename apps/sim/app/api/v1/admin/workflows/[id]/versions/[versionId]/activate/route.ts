import { activateAdminWorkflowVersion } from '@/lib/admin/workflows/deploy'
import { adminV1ActivateWorkflowVersionContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const maxDuration = 120

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ActivateWorkflowVersionContract,
  operation: activateAdminWorkflowVersion.operation,
  useCase: activateAdminWorkflowVersion,
  errorPolicy: adminErrorPolicy('Failed to activate deployment version'),
  mapInput: ({ params }) => ({ workflowId: params.id, version: params.versionId }),
})
