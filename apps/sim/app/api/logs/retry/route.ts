import { retryRunsContract } from '@/lib/api/contracts/logs'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { retryWorkflowRuns } from '@/lib/workflows/application/retry-workflow-runs'

const errorPolicy = {
  ...internalOrchestrationErrorPolicy,
  unhandled: () => internalErrorResponse(500, { error: 'Failed to retry runs' }),
}

export const POST = defineInternalJsonRoute({
  contract: retryRunsContract,
  auth: internalSessionAuth,
  operation: workflowOperations.retryRuns,
  rateLimit: internalRateLimits.user({ bucketName: 'logs-retry' }),
  errorPolicy,
  mapInput: ({ body }) => ({
    assertedWorkspaceId: body.workspaceId,
    runIds: body.runIds,
    from: body.from,
  }),
  useCase: retryWorkflowRuns,
})
