import { exportWorkflowStateContract, workflowStateSchema } from '@/lib/api/contracts/workflows'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalWorkflowErrorPolicies } from '@/lib/workflows/api'
import { exportWorkflow } from '@/lib/workflows/application/import-export'

export const dynamic = 'force-dynamic'

/**
 * GET /api/workflows/[id]/export — a workflow's draft for the app's export. `headSafe: false`
 * because the use case records a `WORKFLOW_EXPORTED` audit event.
 */
export const GET = defineInternalJsonRoute({
  contract: exportWorkflowStateContract,
  auth: internalSessionAuth,
  headSafe: false,
  operation: exportWorkflow.operation,
  rateLimit: internalRateLimits.none({ reason: 'Workspace member workflow export' }),
  errorPolicy: internalWorkflowErrorPolicies.concealWorkflowAuthorization,
  mapInput: ({ params }) => ({ workflowId: params.id }),
  useCase: exportWorkflow,
  present: ({ payload }) => ({ data: { state: workflowStateSchema.parse(payload.state) } }),
})
