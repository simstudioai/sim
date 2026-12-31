import {
  deleteCustomToolContract,
  listCustomToolsContract,
  upsertCustomToolsContract,
} from '@/lib/api/contracts/tools/custom'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { customToolOperations } from '@/lib/custom-tools/application/operations'
import {
  deleteAvailableCustomToolUseCase,
  listAvailableCustomToolsUseCase,
  upsertAvailableCustomToolsUseCase,
} from '@/lib/custom-tools/application/use-cases'
import { captureServerEvent } from '@/lib/posthog/server'

/**
 * The workspace editor's custom-tool surface: session authentication, the
 * editor's wire shapes, and product analytics. Authorization (workspace role and
 * the `custom_tools.use` permission-group capability) and semantic audit belong
 * to the custom-tool use cases the v2 API and the Assistant call as well.
 */
export const GET = defineInternalJsonRoute({
  contract: listCustomToolsContract,
  auth: internalSessionAuth,
  operation: customToolOperations.listAvailable,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated workspace UI custom tool reads retain their existing admission policy.',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => ({ workspaceId: query.workspaceId }),
  useCase: listAvailableCustomToolsUseCase,
  present: ({ tools }) => ({ data: tools }),
})

export const POST = defineInternalJsonRoute({
  contract: upsertCustomToolsContract,
  auth: internalSessionAuth,
  operation: customToolOperations.upsert,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated workspace UI custom tool saves retain their existing admission policy.',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: upsertAvailableCustomToolsUseCase,
  onSuccess: ({ principal, input, result }) => {
    for (const tool of result.saved) {
      captureServerEvent(
        principal.userId,
        'custom_tool_saved',
        {
          tool_id: tool.id,
          workspace_id: input.workspaceId,
          tool_name: tool.title,
          source: input.source,
        },
        {
          groups: { workspace: input.workspaceId },
          setOnce: { first_custom_tool_saved_at: new Date().toISOString() },
        }
      )
    }
  },
  present: ({ tools }) => ({ success: true as const, data: tools }),
})

export const DELETE = defineInternalJsonRoute({
  contract: deleteCustomToolContract,
  auth: internalSessionAuth,
  operation: customToolOperations.deleteAvailable,
  rateLimit: internalRateLimits.none({
    reason:
      'Authenticated workspace UI custom tool deletions retain their existing admission policy.',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => ({
    workspaceId: query.workspaceId,
    toolId: query.id,
    source: query.source,
  }),
  useCase: deleteAvailableCustomToolUseCase,
  onSuccess: ({ principal, input, result }) => {
    captureServerEvent(
      principal.userId,
      'custom_tool_deleted',
      { tool_id: result.tool.id, workspace_id: input.workspaceId, source: input.source },
      { groups: { workspace: input.workspaceId } }
    )
  },
  present: () => ({ success: true as const }),
})
