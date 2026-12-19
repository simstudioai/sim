import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { managementToolContracts } from '@/lib/api/contracts/mothership-management-tools'
import { openResourceOutputSchema } from '@/lib/api/contracts/mothership-resource-tools'
import { OAUTH_API_READ_SCOPE } from '@/lib/auth/oauth-provider'
import { withDelegatedApiScopes } from '@/lib/core/application/delegated-api-scopes'
import { messageForCopilotApplicationError } from '@/lib/mothership/application/errors'
import { runSecretAuthority } from '@/lib/mothership/auth/run-authority'
import { projectToolErrorMessageForCopilot } from '@/lib/mothership/request/tools/resolved-secret-result'
import { searchResourceFromToolResult } from '@/lib/mothership/resources/search-tool-result'
import type { ToolExecutionResult, ToolHandler } from '@/lib/mothership/tool-executor/types'
import { routeExecution } from '@/lib/mothership/tools/server/router'

const logger = createLogger('ServerToolAdapter')

export function createServerToolHandler(toolId: string): ToolHandler {
  const execute: ToolHandler = async (params, context): Promise<ToolExecutionResult> => {
    const enrichedParams = { ...params }
    if (toolId !== 'open_resource' && !managementToolContracts.some((tool) => tool.id === toolId)) {
      if (!enrichedParams.workflowId && context.workflowId)
        enrichedParams.workflowId = context.workflowId
      if (context.workspaceId) enrichedParams.workspaceId = context.workspaceId
    }

    try {
      const result = await routeExecution(toolId, enrichedParams, {
        userId: context.userId,
        userHoldsGrants: runSecretAuthority(context).secretActorUserId === context.userId,
        workspaceId: context.workspaceId,
        organizationId: context.organizationId,
        chatOrganizationId: context.chatOrganizationId,
        executionId: context.executionId,
        toolCallId: context.toolCallId,
        copilotToolExecution: context.copilotToolExecution,
        copilotResourceAdmission: context.copilotResourceAdmission,
        mcpBlockId: context.mcpBlockId,
        executorDelegationOrigin: context.executorDelegationOrigin,
        boundWorkflowExecutionId: context.boundWorkflowExecutionId,
        requestMode: context.requestMode,
        searchSurface: context.searchSurface,
        memberActivitySurface: context.memberActivitySurface,
        assistantSearch: context.assistantSearch,
        billingAttribution: context.billingAttribution,
        userPermission: context.userPermission ?? undefined,
        chatId: context.chatId,
        messageId: context.messageId,
        parentToolCallId: context.parentToolCallId,
        abortSignal: context.abortSignal,
        resolvedSecretTraceRegistry: context.resolvedSecretTraceRegistry,
      })

      const rec = isRecordLike(result) ? (result as Record<string, unknown>) : null
      if (rec?.success === false) {
        const message =
          (typeof rec.error === 'string' && rec.error) ||
          (typeof rec.message === 'string' && rec.message) ||
          `${toolId} failed`
        return { success: false, error: message, output: result }
      }
      const searchResource =
        toolId === 'search_workspace'
          ? searchResourceFromToolResult(enrichedParams, result, context)
          : undefined
      return {
        success: true,
        output: result,
        ...(searchResource ? { resources: [searchResource] } : {}),
        ...(toolId === 'open_resource'
          ? { resources: openResourceOutputSchema.parse(result).resources }
          : {}),
      }
    } catch (error) {
      const caughtError = toError(error)
      // The generic projection below records the swallowed cause on the active
      // span itself (messageForCopilotApplicationError) so Tempo carries it.
      logger.error(
        'Server tool execution failed',
        {
          toolId,
          abortSignalAborted: context.abortSignal?.aborted ?? false,
        },
        caughtError
      )
      const safeMessage = projectToolErrorMessageForCopilot(
        messageForCopilotApplicationError(error),
        context.resolvedSecretTraceRegistry,
        toolId
      )
      return {
        success: false,
        error: `[${toolId}] ${safeMessage}`,
      }
    }
  }
  // A run with no caller of its own (an unattributed inbox message) executes as the workspace owner,
  // whose live role the tools' operations authorize. It holds only the read grant, as in the CLI
  // lane, so the router refuses any call whose arguments write.
  return (params, context) =>
    context.secretActorUserId === null
      ? withDelegatedApiScopes([OAUTH_API_READ_SCOPE], () => execute(params, context))
      : execute(params, context)
}
