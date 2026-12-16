import { FolderLockedError, FolderNotFoundError } from '@sim/platform-authz/workflow'
import { importAdminWorkflow } from '@/lib/admin/workflows/import'
import { adminV1ImportWorkflowContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorEnvelope, adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import {
  defineInternalJsonRoute,
  extendInternalErrorPolicy,
  internalErrorResponse,
} from '@/lib/api/server/routes'
import { asOrchestrationError } from '@/lib/core/orchestration/types'

/**
 * A missing target folder is the caller's 400, a locked one keeps the lock's bare `{ error }` 423,
 * and any not-found failure is the workspace's.
 */
export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ImportWorkflowContract,
  operation: importAdminWorkflow.operation,
  useCase: importAdminWorkflow,
  errorPolicy: extendInternalErrorPolicy(adminErrorPolicy('Failed to import workflow'), (error) => {
    if (error instanceof FolderNotFoundError) {
      return adminErrorEnvelope(400, 'BAD_REQUEST', error.message)
    }
    if (error instanceof FolderLockedError) {
      return internalErrorResponse(error.status, { error: error.message })
    }
    if (asOrchestrationError(error)?.code === 'not_found') {
      return adminErrorEnvelope(404, 'NOT_FOUND', 'Workspace not found')
    }
    return null
  }),
  mapInput: ({ body }) => body,
})
