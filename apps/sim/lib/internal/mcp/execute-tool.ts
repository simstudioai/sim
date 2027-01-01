import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { resolvePrincipalSubject } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isPlainRecord } from '@sim/utils/object'
import {
  capExecutionTimeoutMs,
  getAsyncExecutionTimeoutForBillingAttribution,
  getRemainingExecutionMs,
} from '@/lib/core/execution-limits'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { MANAGED_MCP_DELEGATION_AUDIENCE } from '@/lib/credentials/application/authorization'
import { ManagedMcpCredentialError } from '@/lib/credentials/managed-mcp'
import { resolveMcpOperationPrincipal } from '@/lib/internal/mcp/principal'
import {
  classifyInternalToolIdentityFault,
  internalToolIdentityFaultMessage,
  internalToolIdentityFaultStatus,
} from '@/lib/internal/tool-operations/identity-faults'
import {
  internalToolHoldsGrants,
  type InternalToolOperationHandler,
} from '@/lib/internal/tool-operations/types'
import { MCP_SERVER_DELEGATION_AUDIENCE } from '@/lib/mcp/application/authorization'
import { executeManagedMcpToolUseCase } from '@/lib/mcp/application/execute-managed-tool'
import {
  type ExecuteMcpToolInput,
  type ExecuteMcpToolResult,
  executeMcpToolUseCase,
  McpToolsNotAllowedError,
} from '@/lib/mcp/application/execute-tool'
import { McpOauthRedirectRequired } from '@/lib/mcp/oauth'
import { parseMcpToolArguments } from '@/lib/mcp/tool-arguments'
import { McpOauthAuthorizationRequiredError } from '@/lib/mcp/types'
import {
  categorizeError,
  isManagedMcpConnectionId,
  MANAGED_MCP_CONNECTION_PREFIX,
  parseMcpToolTarget,
} from '@/lib/mcp/utils'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  createCopilotApplicationPrincipal,
  requireTrustedCopilotExecutionContext,
} from '@/lib/mothership/auth/application-delegation'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'
import {
  ResolvedSecretTraceProvenanceAccumulator,
  type ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('McpInternalOperation')

async function createResponse(
  body: Record<string, unknown>,
  status: number,
  provenance: ResolvedSecretTraceProvenanceAccumulator | undefined,
  registry: ResolvedSecretTraceRegistry | undefined,
  toolId: string
): Promise<Response> {
  if (!provenance || !registry) return Response.json(body, { status })
  const targetRegistry = registry.forkForToolCall()
  const imported = await targetRegistry.importCrossingProvenance(
    provenance.exportProvenance(),
    body,
    { trusted: true, origin: `tool.${toolId}` }
  )
  if (!imported) {
    return Response.json(
      { success: false, error: 'Internal tool response metadata could not be verified' },
      { status: 502, statusText: 'Bad Gateway' }
    )
  }
  registry.mergeToolCallRegistry(targetRegistry)
  return Response.json(body, { status })
}

export const executeMcpTool: InternalToolOperationHandler = async (request) => {
  request.signal?.throwIfAborted()
  let target: ReturnType<typeof parseMcpToolTarget>
  try {
    if (request.toolId === 'mcp_run_operation') {
      if (!isPlainRecord(request.input)) throw new Error('MCP operation input is required')
      const { server, tool } = request.input
      if (
        typeof server !== 'string' ||
        !server.trim() ||
        typeof tool !== 'string' ||
        !tool.trim()
      ) {
        throw new Error('MCP server and operation name are required')
      }
      const targetId = server
      if (targetId.startsWith(MANAGED_MCP_CONNECTION_PREFIX) && !isManagedMcpConnectionId(targetId))
        throw new Error('Invalid managed MCP connection ID')
      target = isManagedMcpConnectionId(targetId)
        ? { kind: 'managed_connection', credentialId: targetId, toolName: tool }
        : { kind: 'shared_server', serverId: targetId, toolName: tool }
    } else {
      target = parseMcpToolTarget(request.toolId)
    }
  } catch (error) {
    return Response.json(
      { success: false, error: getErrorMessage(error, 'Invalid MCP tool ID') },
      { status: 400 }
    )
  }
  const toolName = target.toolName
  const targetId = target.kind === 'shared_server' ? target.serverId : target.credentialId

  if (!request.context.workspaceId) {
    return Response.json(
      {
        success: false,
        error: `Missing workspaceId in execution context for MCP tool ${toolName}`,
      },
      { status: 400 }
    )
  }
  if (!request.context.billingAttribution) {
    return Response.json(
      {
        success: false,
        error: `Missing billing attribution in execution context for MCP tool ${toolName}`,
      },
      { status: 400 }
    )
  }
  const args = parseMcpToolArguments(request.input)
  if (!args)
    return Response.json({ success: false, error: 'Invalid request format' }, { status: 400 })

  let provenance: ResolvedSecretTraceProvenanceAccumulator | undefined
  try {
    const audience =
      target.kind === 'shared_server'
        ? MCP_SERVER_DELEGATION_AUDIENCE
        : MANAGED_MCP_DELEGATION_AUDIENCE
    const resourceScope =
      target.kind === 'managed_connection'
        ? { credentialId: target.credentialId }
        : { mcpServerId: target.serverId }
    /** Workspace chat tools act as their authenticated subject without requiring a workflow. */
    const principal =
      request.context.copilotToolExecution && !request.context.mcpBlockId
        ? createCopilotApplicationPrincipal(
            requireTrustedCopilotExecutionContext({
              ...request.context,
              userIsActing: Boolean(
                request.context.userId &&
                internalToolHoldsGrants(request.context, request.context.userId)
              ),
            }),
            {
              audience,
              resourceScope,
              ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS,
              createDelegationId: (context) => `copilot-tool:${context.toolCallId}`,
            }
          )
        : await resolveMcpOperationPrincipal(request.context, audience, resourceScope)
    request.signal?.throwIfAborted()
    const subject = resolvePrincipalSubject(principal)
    provenance =
      request.context.resolvedSecretTraceRegistry && subject?.kind === 'sim_user'
        ? new ResolvedSecretTraceProvenanceAccumulator({
            userId: subject.userId,
            workspaceId: request.context.workspaceId,
          })
        : undefined
    const policyTimeoutMs = getAsyncExecutionTimeoutForBillingAttribution(
      request.context.billingAttribution
    )
    const timeoutMs = capExecutionTimeoutMs(
      policyTimeoutMs,
      getRemainingExecutionMs(request.signal)
    )
    const commonInput = {
      workspaceId: request.context.workspaceId,
      toolName,
      arguments: args,
      callChain: request.context.callChain,
      timeoutMs,
      signal: request.signal,
      checkOnly: request.context.checkOnly,
    }
    /**
     * The gate on a tool named by its own id told of what a shared server checks; one named in a call
     * has no such gate. A managed connection also checks `integrations.manage`, which no gate does.
     */
    const execute = <T>(run: () => T): T =>
      request.toolId === 'mcp_run_operation' ? run() : withoutExemptionListener(run)
    let result: ExecuteMcpToolResult
    if (target.kind === 'shared_server') {
      const input: ExecuteMcpToolInput = {
        ...commonInput,
        serverId: target.serverId,
        onResolvedSecretTraceProvenance: provenance
          ? (value) => provenance?.record(value)
          : undefined,
      }
      result = await execute(() => executeMcpToolUseCase.execute({ principal, input }))
    } else {
      const input = {
        ...commonInput,
        credentialId: target.credentialId,
      }
      result = await executeManagedMcpToolUseCase.execute({ principal, input })
    }
    request.signal?.throwIfAborted()
    /** A checked call's output is what the check learned, for the executor's placeholder. */
    const body =
      'checked' in result
        ? { success: true, output: result }
        : request.toolId === 'mcp_run_operation'
          ? result
          : result.success
            ? { success: true, data: { success: true, output: result.output } }
            : { success: false, error: result.error }
    return createResponse(
      body,
      result.success ? 200 : 400,
      provenance,
      request.context.resolvedSecretTraceRegistry,
      request.toolId
    )
  } catch (error) {
    request.signal?.throwIfAborted()
    const identityFault = classifyInternalToolIdentityFault(error)
    if (identityFault) {
      return Response.json(
        { success: false, error: internalToolIdentityFaultMessage(identityFault) },
        { status: internalToolIdentityFaultStatus(identityFault) }
      )
    }
    if (error instanceof McpToolsNotAllowedError) {
      return createResponse(
        { success: false, error: error.message },
        403,
        provenance,
        request.context.resolvedSecretTraceRegistry,
        request.toolId
      )
    }
    if (error instanceof ManagedMcpCredentialError && error.statusCode === 401) {
      return createResponse(
        {
          success: false,
          error: 'OAuth re-authorization required',
          code: 'reauth_required',
          serverId: targetId,
        },
        401,
        provenance,
        request.context.resolvedSecretTraceRegistry,
        request.toolId
      )
    }
    if (
      error instanceof McpOauthAuthorizationRequiredError ||
      error instanceof McpOauthRedirectRequired ||
      error instanceof UnauthorizedError
    ) {
      const oauthServerId =
        error instanceof McpOauthAuthorizationRequiredError ? error.serverId : targetId
      return createResponse(
        {
          success: false,
          error: 'OAuth re-authorization required',
          code: 'reauth_required',
          serverId: oauthServerId,
        },
        401,
        provenance,
        request.context.resolvedSecretTraceRegistry,
        request.toolId
      )
    }

    if (error instanceof ManagedMcpCredentialError) {
      return createResponse(
        {
          success: false,
          error: error.statusCode === 404 ? 'Resource not found' : 'Managed MCP connection failed',
        },
        error.statusCode,
        provenance,
        request.context.resolvedSecretTraceRegistry,
        request.toolId
      )
    }

    const orchestrationError = asOrchestrationError(error)
    if (orchestrationError) {
      const message =
        orchestrationError.code === 'not_found' &&
        orchestrationError.message !== 'Tool not found on the specified server'
          ? 'Resource not found'
          : orchestrationError.message
      return createResponse(
        { success: false, error: message },
        statusForOrchestrationError(orchestrationError.code),
        provenance,
        request.context.resolvedSecretTraceRegistry,
        request.toolId
      )
    }

    const categorized = categorizeError(error)
    if (categorized.status === 408) provenance?.markIncomplete('mcp-tool-execution-timeout')
    logger.error('MCP tool execution failed', {
      error: getErrorMessage(error),
      requestId: request.requestId,
      serverId: targetId,
      toolName,
    })
    return createResponse(
      { success: false, error: categorized.message },
      categorized.status,
      provenance,
      request.context.resolvedSecretTraceRegistry,
      request.toolId
    )
  }
}
