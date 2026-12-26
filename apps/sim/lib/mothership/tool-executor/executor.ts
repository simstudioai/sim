import { createLogger } from '@sim/logger'
import { permissionSatisfies, type PermissionType } from '@sim/platform-authz/workspace'
import { openResourceInputSchema } from '@/lib/api/contracts/mothership-resource-tools'
import { runCustomMcpTool } from '@/lib/assistant-actions/application/run-custom-mcp-tool'
import { takeAssistantActionExecution } from '@/lib/assistant-actions/execution-scope'
import { observeContentDelivery } from '@/lib/core/application'
import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { isCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { isNonIntegrationTool } from '@/lib/integrations/tool-catalog'
import { executeCopilotAssistantAction } from '@/lib/mothership/application/assistant-actions'
import { messageForCopilotApplicationError } from '@/lib/mothership/application/errors'
import { resolveInvocationWorkspace } from '@/lib/mothership/application/workspace-target'
import { ASSISTANT_TOOLS, isAssistantActionTool } from '@/lib/mothership/assistant/tool-policy'
import { runHoldsGrants } from '@/lib/mothership/auth/run-authority'
import { isToolAllowed, TOOL_NOT_ALLOWED_MESSAGE } from '@/lib/mothership/chat/policy'
import { createRegistryContentGate } from '@/lib/mothership/content-delivery'
import { prepareCopilotEnvironmentContext } from '@/lib/mothership/environment-context'
import { isOwnerScopedFile } from '@/lib/mothership/file-owners'
import { recordSecretUsage } from '@/lib/secrets/usage/record'
import { recordToolRefusal, type ToolRefusalReason } from '@/lib/tool-execution/refusal-audit'
import { executeTool as executeAppTool } from '@/tools'
import { getToolEntry, isClientExecuted, isKnownTool, isSimExecuted } from './router'
import type { ToolExecutionContext, ToolExecutionResult, ToolHandler } from './types'

const logger = createLogger('ToolExecutor')

const handlerRegistry = new Map<string, ToolHandler>()

export function registerHandler(toolId: string, handler: ToolHandler): void {
  handlerRegistry.set(toolId, handler)
}

export function registerHandlers(entries: Record<string, ToolHandler>): void {
  for (const [toolId, handler] of Object.entries(entries)) {
    handlerRegistry.set(toolId, handler)
  }
}

function hasHandler(toolId: string): boolean {
  return handlerRegistry.has(toolId)
}

export function clearHandlers(): void {
  handlerRegistry.clear()
}

/** Audits a call this turn may not make. A tool that is only offered or planned never gets here. */
export function recordRefusedChatTool(
  toolId: string,
  reason: ToolRefusalReason,
  context: ToolExecutionContext
): void {
  recordToolRefusal({
    toolId,
    reason,
    context: { ...context, governedSubjectHoldsGrants: runHoldsGrants(context) },
  })
}

export async function executeTool(
  toolId: string,
  params: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  if (!(await isToolAllowed(toolId, context))) {
    recordRefusedChatTool(toolId, 'CHAT_TOOL_NOT_ALLOWED', context)
    return { success: false, error: TOOL_NOT_ALLOWED_MESSAGE }
  }
  if (toolId === 'open_resource') {
    const parsed = openResourceInputSchema.safeParse(params)
    if (
      parsed.success &&
      parsed.data.resources.every(
        (resource) =>
          resource.type === 'file' && resource.owner && isOwnerScopedFile(resource.owner)
      )
    ) {
      if (context.targetWorkspaceId)
        return { success: false, error: 'These file owners do not take a workspace target' }
      return executeBoundTool(toolId, params, context)
    }
  }
  if (context.organizationId) {
    if (
      context.workspaceId ||
      context.workflowId ||
      !['agent', 'assistant', 'plan'].includes(context.requestMode ?? '')
    )
      return { success: false, error: 'Invalid organization execution scope' }
    const organizationTools =
      context.requestMode === 'assistant'
        ? [...ASSISTANT_TOOLS].filter((id) => id !== 'run_function')
        : [
            'list_workspaces',
            'search_workspace',
            'read_document',
            'list_my_activity',
            'search_sources',
            ...(params.scope !== 'workspace' ? ['settings'] : []),
          ]
    if (
      organizationTools.includes(toolId) ||
      (context.requestMode === 'assistant' && isAssistantActionTool(toolId))
    ) {
      if (context.targetWorkspaceId)
        return {
          success: false,
          error: 'Organization and account operations do not take a workspace target',
        }
      return executeBoundTool(toolId, params, context)
    }
    if (context.requestMode === 'assistant') {
      return {
        success: false,
        error: 'This operation is not available in Search Assistant.',
      }
    }
    if (toolId === 'sim_cli') return executeBoundTool(toolId, params, context)
    if (['run_code', 'run_function'].includes(toolId) && !context.targetWorkspaceId)
      return executeBoundTool(toolId, params, context)
  }
  if (context.organizationId || context.targetWorkspaceId) {
    try {
      const target = await resolveInvocationWorkspace(
        { ...context, userIsActing: runHoldsGrants(context) },
        context.targetWorkspaceId
      )
      const chatOrganizationId = context.organizationId
      const environment = await prepareCopilotEnvironmentContext(
        context.userId,
        target.workspaceId,
        { includeSecrets: context.requestMode !== 'assistant' }
      )
      try {
        const result = await withWorkspaceInvocationScope(
          { workspaceId: target.workspaceId, organizationId: chatOrganizationId },
          () =>
            executeBoundTool(toolId, params, {
              ...context,
              ...environment,
              workspaceId: target.workspaceId,
              organizationId: undefined,
              ...(chatOrganizationId
                ? {
                    chatOrganizationId,
                    secretActorUserId: context.userId,
                    secretMountPolicy: undefined,
                    // Only an organization chat takes the target's role: a workspace chat targets
                    // its own workspace, and its context permission may be a deliberate cap.
                    userPermission: target.permission ?? context.userPermission,
                  }
                : {}),
            })
        )
        return chatOrganizationId && result.resources?.length
          ? {
              ...result,
              resources: result.resources.map((resource) => ({
                ...resource,
                workspaceId: target.workspaceId,
              })),
            }
          : result
      } finally {
        await context.resolvedSecretTraceRegistry?.importProvenance(
          environment.resolvedSecretTraceRegistry.exportProvenance(),
          { trusted: true, origin: 'organization-workspace-tool' }
        )
      }
    } catch (error) {
      logger.error('Workspace-targeted tool execution failed', {
        toolId,
        error: getSafeErrorDiagnostics(error),
      })
      return { success: false, error: messageForCopilotApplicationError(error) }
    }
  }
  return executeBoundTool(toolId, params, context)
}

async function executeBoundTool(
  toolId: string,
  params: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  if (
    context.requestMode === 'assistant' &&
    !ASSISTANT_TOOLS.has(toolId) &&
    !isAssistantActionTool(toolId)
  ) {
    return {
      success: false,
      error: 'This operation is not available in Search Assistant.',
    }
  }
  // Client-routed tools (e.g. run_workflow) are normally executed in the browser and never
  // reach this point in interactive mode. In headless mode (Mothership block, no browser) there
  // is no client to delegate to, so fall back to the registered server-side handler when one
  // exists — otherwise the call would route to executeAppTool and throw "Tool not found".
  const usesHeadlessClientFallback = isClientExecuted(toolId) && hasHandler(toolId)

  /**
   * Client-routed tools carry no catalog `requiredPermission` because the browser runs them
   * through the workflow APIs, which authorize the caller's own session. The headless fallback
   * has no session to authorize against and runs under the request's principal instead, so it
   * has to supply a bar of its own.
   *
   * Without one, a run whose permission was deliberately capped still reaches `run_workflow`,
   * and `runWorkflowFromCopilot` executes with `enforceCredentialAccess` — resolving the
   * principal's workspace and personal secrets. That is the hole an unattributed inbox message
   * leaves open: `resolveInboxExecutionActor` refuses it a secret actor, but the run still
   * carries the workspace owner as principal.
   */
  const requiredPermission =
    getToolEntry(toolId)?.requiredPermission ?? (usesHeadlessClientFallback ? 'write' : undefined)
  if (
    !context.organizationId &&
    requiredPermission &&
    !permissionSatisfies(
      (context.userPermission ?? null) as PermissionType | null,
      requiredPermission
    )
  ) {
    recordRefusedChatTool(toolId, 'INSUFFICIENT_WORKSPACE_ROLE', context)
    return {
      success: false,
      error: `Permission denied: ${toolId} requires ${requiredPermission} access. You have '${context.userPermission ?? 'none'}' permission.`,
    }
  }

  /**
   * Every stored item a Sim-side tool returns to Chat — through a use case it calls directly, or
   * through the CLI it runs — is admitted against this call's registry, so its secrets are redacted
   * from the result and an unknown item is refused on its own.
   */
  const gate = createRegistryContentGate({
    registry: context.resolvedSecretTraceRegistry,
    workspaceId: context.workspaceId,
    organizationId: context.chatOrganizationId ?? context.organizationId,
    actorUserId: context.userId,
  })
  return observeContentDelivery(gate, () => executeGatedTool(toolId, params, context))
}

async function executeGatedTool(
  toolId: string,
  params: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  const usesHeadlessClientFallback = isClientExecuted(toolId) && hasHandler(toolId)
  return withResourceOutboundScope(context, async () => {
    if (isCustomMcpToolId(toolId)) return executeCustomMcpTool(toolId, params, context)
    const canUseRegisteredHandler =
      hasHandler(toolId) &&
      (!isKnownTool(toolId) || isSimExecuted(toolId) || usesHeadlessClientFallback)
    if (!canUseRegisteredHandler) {
      if (isNonIntegrationTool(toolId)) {
        return {
          success: false,
          error: `${toolId} is not an integration tool. Use the dedicated Chat tool for this instead.`,
        }
      }
      const appParams = buildAppToolParams(params, context)
      const options = {
        ...(context.resolvedSecretTraceRegistry
          ? { resolvedSecretTraceRegistry: context.resolvedSecretTraceRegistry }
          : {}),
        ...(context.abortSignal ? { signal: context.abortSignal } : {}),
        operationContext: {
          userId: context.userId,
          governedUserId: context.userId,
          governedSubjectHoldsGrants: runHoldsGrants(context),
          workflowId: context.workflowId,
          workspaceId: context.workspaceId,
          organizationId: context.organizationId,
          executionId: context.executionId,
          chatId: context.chatId,
          runId: context.runId,
          toolCallId: context.toolCallId,
          mcpBlockId: context.mcpBlockId,
          executorDelegationOrigin: context.executorDelegationOrigin ?? {
            subjectUserId: context.userId,
            workflowId: context.workflowId,
            ...(context.executionId ? { executionId: context.executionId } : {}),
          },
          copilotToolExecution: context.copilotToolExecution,
          userIsActing: runHoldsGrants(context),
          copilotInteractionMode: context.copilotInteractionMode,
          toolApprovalsEnabled: context.toolApprovalsEnabled,
          requestMode: context.requestMode,
          billingAttribution: context.billingAttribution,
          resolvedSecretTraceRegistry: context.resolvedSecretTraceRegistry,
        },
      }
      try {
        return await (Object.keys(options).length > 0
          ? executeAppTool(toolId, appParams, options)
          : executeAppTool(toolId, appParams))
      } finally {
        recordAppToolSecretUsage(context)
      }
    }

    if (context.abortSignal?.aborted) {
      logger.warn('Tool execution skipped: abort signal already set', {
        toolId,
        abortReason: context.abortSignal.reason ?? 'unknown',
      })
      return {
        success: false,
        error: 'Execution aborted: abort signal was set before tool started',
      }
    }

    const handler = handlerRegistry.get(toolId)
    if (!handler) {
      logger.warn('No handler registered for tool', { toolId })
      return { success: false, error: `No handler for tool: ${toolId}` }
    }

    try {
      const { activity: _activity, ...executionParams } = params
      return await handler(executionParams, context)
    } catch (error) {
      logger.error('Tool execution failed', {
        toolId,
        error: getSafeErrorDiagnostics(error),
        abortSignalAborted: context.abortSignal?.aborted ?? false,
      })
      return { success: false, error: messageForCopilotApplicationError(error) }
    }
  })
}

/** Runs only the call Assistant admitted for this invocation, on the person's own connection. */
async function executeCustomMcpTool(
  toolId: string,
  params: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  try {
    const admitted = takeAssistantActionExecution(context, toolId, params)
    if (!admitted)
      return {
        success: false,
        error: 'Call this tool directly with call_integration_tool, so it can be checked first.',
      }
    return await executeCopilotAssistantAction(context, runCustomMcpTool, {
      toolId,
      args: params,
      ...admitted,
      signal: context.abortSignal,
    })
  } catch (error) {
    logger.error('Custom source tool failed', {
      toolCallId: context.toolCallId,
      error: getSafeErrorDiagnostics(error),
    })
    return { success: false, error: messageForCopilotApplicationError(error) }
  }
}

/**
 * Records the secrets an integration tool call resolved.
 *
 * `resolveToolEnvReferences` in `@/tools` substitutes `{{SECRET}}` into a tool's
 * `user-only` params — an API key reaching Slack or Stripe is as real a use as one read in
 * sandboxed code, and without this the trail reports "never used" for it. Every tool call
 * gets its own registry (`forkForInputPaths([])` returns one with no active entries), so this
 * counts only what THIS call resolved rather than everything earlier in the turn.
 *
 * Only the `executeAppTool` branch reaches here. `function_execute` takes the registered-handler
 * branch and records its own mounted secrets, so the two never count the same resolution twice.
 */
function recordAppToolSecretUsage(context: ToolExecutionContext): void {
  const registry = context.resolvedSecretTraceRegistry
  if (!registry || !context.workspaceId) return
  recordSecretUsage(registry.getResolvedSecretUsage(), {
    workspaceId: context.workspaceId,
    source: 'copilot',
    actorUserId: context.userId,
    trigger: 'copilot',
  })
}

function buildAppToolParams(
  params: Record<string, unknown>,
  context: ToolExecutionContext
): Record<string, unknown> {
  const result = { ...params }

  if (
    context.requestMode !== 'assistant' &&
    result.credentialId &&
    !result.credential &&
    !result.oauthCredential
  ) {
    result.credential = result.credentialId
  }

  /**
   * Built only from the trusted execution context. The model's arguments arrive in `params`, so
   * any `_context` there is the model's: `@/tools` reads keys such as `callChain`,
   * `isDeployedContext` and `billingAttribution` from it, and none may be model-chosen.
   */
  result._context = {
    userId: context.userId,
    workflowId: context.workflowId,
    workspaceId: context.workspaceId,
    organizationId: context.organizationId,
    chatId: context.chatId,
    executionId: context.executionId,
    runId: context.runId,
    copilotToolExecution: context.copilotToolExecution,
    requestMode: context.requestMode,
    currentAgentId: context.currentAgentId,
    enforceCredentialAccess: true,
    // The secret authority `function_execute` applies: no secret actor resolves nothing; the
    // policy bounds names.
    envReferenceMode:
      context.requestMode === 'assistant' || context.secretActorUserId === null ? 'off' : undefined,
    secretMountPolicy: context.secretMountPolicy,
    ...(context.billingAttribution ? { billingAttribution: context.billingAttribution } : {}),
  }

  return result
}
