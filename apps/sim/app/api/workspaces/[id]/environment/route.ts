import {
  getWorkspaceEnvironmentContract,
  removeWorkspaceEnvironmentContract,
  upsertWorkspaceEnvironmentContract,
} from '@/lib/api/contracts/environment'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { captureServerEvent } from '@/lib/posthog/server'
import { secretOperations } from '@/lib/secrets/application/operations'
import {
  readWorkspaceEnvironmentUseCase,
  removeWorkspaceEnvironmentUseCase,
  upsertWorkspaceEnvironmentUseCase,
} from '@/lib/secrets/application/use-cases'

const rateLimit = internalRateLimits.none({
  reason: 'Preserve existing internal workspace environment behavior',
})

/** GET /api/workspaces/[id]/environment - Workspace and personal secrets, masked for the caller. */
export const GET = defineInternalJsonRoute({
  contract: getWorkspaceEnvironmentContract,
  auth: internalSessionAuth,
  operation: secretOperations.list,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id }),
  useCase: readWorkspaceEnvironmentUseCase,
  present: (data) => ({ data }),
})

/** PUT /api/workspaces/[id]/environment - Sets several workspace secrets at once. */
export const PUT = defineInternalJsonRoute({
  contract: upsertWorkspaceEnvironmentContract,
  auth: internalSessionAuth,
  operation: secretOperations.set,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, variables: body.variables }),
  useCase: upsertWorkspaceEnvironmentUseCase,
  onSuccess: ({ principal, input, result }) => {
    if (result.totalKeys === null) return
    captureServerEvent(principal.userId, 'environment_updated', {
      workspace_id: input.workspaceId,
      key_count: result.keys.length,
    })
  },
  present: () => ({ success: true as const }),
})

/** DELETE /api/workspaces/[id]/environment - Removes several workspace secrets at once. */
export const DELETE = defineInternalJsonRoute({
  contract: removeWorkspaceEnvironmentContract,
  auth: internalSessionAuth,
  operation: secretOperations.delete,
  rateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, keys: body.keys }),
  useCase: removeWorkspaceEnvironmentUseCase,
  onSuccess: ({ principal, input, result }) => {
    if (result.remainingKeysCount === null) return
    captureServerEvent(principal.userId, 'environment_deleted', {
      workspace_id: input.workspaceId,
      key_count: result.keys.length,
    })
  },
  present: () => ({ success: true as const }),
})
