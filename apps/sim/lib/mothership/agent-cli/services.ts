import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { AgentCliExecutionContext } from '@/lib/mothership/agent-cli'
import type { WorkspaceFreeEngine } from '@/lib/mothership/agent-cli/engines'
import { prepareCliSession } from '@/lib/mothership/agent-cli/execute'
import { readCliInputFile } from '@/lib/mothership/agent-cli/run-cli'
import { applySink } from '@/lib/mothership/agent-cli/sink'
import { resolveInvocationWorkspace } from '@/lib/mothership/application/workspace-target'
import {
  COPILOT_APPLICATION_DELEGATION_TTL_MS,
  createTrustedOrganizationCopilotPrincipal,
  requireTrustedCopilotExecutionContext,
  requireTrustedOrganizationCopilotContext,
} from '@/lib/mothership/auth/application-delegation'
import { runHoldsGrants, runMayUseTool } from '@/lib/mothership/auth/run-authority'
import { authorizeOrganizationChatDelegation } from '@/lib/mothership/chat/organization-chats'
import type {
  AgentCliAugmentationInvocation,
  AgentCliRawResult,
  AgentCliRequest,
} from '@/lib/mothership/generated/agent-cli'
import { ResourceChanges } from '@/lib/mothership/generated/resources'
import { TraceSpan } from '@/lib/mothership/observability/trace-spans'
import { withCopilotSpan } from '@/lib/mothership/request/otel'
import { chatSandboxSessionKey } from '@/lib/mothership/tools/sandbox-session-key'
import { routeExecution } from '@/lib/mothership/tools/server/router'

/** Workspace services bind their target before dispatching authorized domain handlers. */
export async function executeAgentCliService(
  request: AgentCliRequest,
  context: AgentCliExecutionContext
): Promise<AgentCliRawResult> {
  context.signal?.throwIfAborted()
  if (context.requestMode !== 'agent' && context.requestMode !== 'plan')
    throw new OrchestrationError('forbidden', 'CLI services require agent mode')
  const organizationId = context.chatOrganizationId ?? context.organizationId
  let target = {
    ...context,
    organizationId,
    workspaceId: organizationId ? undefined : context.workspaceId,
  }
  if (organizationId) requireTrustedOrganizationCopilotContext(target)
  else requireTrustedCopilotExecutionContext(target)
  const invocation = request.invocation
  if (invocation.kind !== 'service' && invocation.kind !== 'stdout')
    throw new OrchestrationError('validation', 'Invalid service invocation')
  if (invocation.kind === 'service' && !runMayUseTool(context, invocation.name))
    throw new OrchestrationError(
      'forbidden',
      `${invocation.name} is available only when a workspace member asks.`
    )
  if (request.fileOwner)
    throw new OrchestrationError('validation', 'Service invocations do not take a file owner')
  const scope =
    invocation.kind === 'service' && invocation.name === 'list_user_projects'
      ? 'account'
      : invocation.kind === 'service' && invocation.name === 'settings'
        ? invocation.input.scope
        : invocation.kind === 'service' &&
            (invocation.name === 'dashboards' ||
              invocation.name === 'tests' ||
              invocation.name === 'changelog')
          ? 'workspace'
          : 'organization'
  if (
    invocation.kind === 'service' &&
    invocation.name !== 'list_workspaces' &&
    Object.hasOwn(invocation.input, 'workspaceId')
  )
    throw new OrchestrationError(
      'validation',
      'Use the invocation workspace target, not service input.workspaceId'
    )
  if (scope === 'workspace') {
    const resolved = await resolveInvocationWorkspace(
      { ...context, userIsActing: runHoldsGrants(context) },
      request.workspaceId
    )
    target = {
      ...context,
      ...resolved,
      organizationId: undefined,
      chatOrganizationId: organizationId,
    }
    requireTrustedCopilotExecutionContext(target)
  } else {
    if (request.workspaceId)
      throw new OrchestrationError(
        'validation',
        'Account and organization services do not take a workspace target'
      )
    if (organizationId) {
      await authorizeOrganizationChat(target)
    } else {
      if (scope !== 'account')
        throw new OrchestrationError(
          'forbidden',
          'This service requires an organization conversation'
        )
      requireTrustedCopilotExecutionContext(target)
      await resolveInvocationWorkspace({ ...context, userIsActing: runHoldsGrants(context) })
    }
  }
  context.signal?.throwIfAborted()
  const execute = async (): Promise<AgentCliRawResult> => {
    const sessionKey = target.chatId ? chatSandboxSessionKey(target.chatId) : null
    const input = invocation.kind === 'service' ? { ...invocation.input } : {}
    if (invocation.kind === 'service' && invocation.inputFiles) {
      const allowedField =
        invocation.name === 'settings'
          ? input.action === 'execute'
            ? 'input'
            : input.action === 'update'
              ? 'changes'
              : undefined
          : undefined
      for (const [field, path] of Object.entries(invocation.inputFiles)) {
        if (field !== allowedField || Object.hasOwn(input, field))
          throw new OrchestrationError(
            'validation',
            'JSON input files must name a supported, omitted JSON flag'
          )
        if (!sessionKey)
          throw new OrchestrationError('validation', 'JSON input files require a chat workbench')
        let bytes: Buffer
        try {
          bytes = await readCliInputFile(sessionKey, path, context.signal)
        } catch {
          context.signal?.throwIfAborted()
          throw new OrchestrationError(
            'validation',
            `Could not read JSON input file "${path}" from this chat workbench; write it first or pass JSON inline`
          )
        }
        try {
          input[field] = JSON.parse(bytes.toString('utf8'))
        } catch {
          throw new OrchestrationError('validation', `JSON input file "${path}" is not valid JSON`)
        }
      }
    }

    const output =
      invocation.kind === 'stdout'
        ? undefined
        : await routeExecution(invocation.name, input, {
            ...target,
            abortSignal: context.signal,
            userStopSignal: context.signal,
          })
    const failure =
      output !== null &&
      typeof output === 'object' &&
      'success' in output &&
      output.success === false
    const message =
      failure &&
      ('error' in output && typeof output.error === 'string'
        ? output.error
        : 'message' in output && typeof output.message === 'string'
          ? output.message
          : 'Service operation failed')
    const resources =
      !failure && output !== null && typeof output === 'object' && 'resources' in output
        ? ResourceChanges.parse(output.resources)
        : []
    if (
      !failure &&
      invocation.kind === 'service' &&
      invocation.name === 'search_sources' &&
      (input.action === 'approve' || input.action === 'setup') &&
      organizationId
    ) {
      const effect = {
        op: 'refresh',
        resource: { type: 'settings', scope: 'organization', organizationId, id: 'integrations' },
      } as const
      resources.push(effect)
    }
    const result: AgentCliRawResult = {
      exitCode: failure ? 1 : 0,
      stdout: invocation.kind === 'stdout' ? invocation.stdout : JSON.stringify(output ?? null),
      stderr: message || '',
      ...(resources?.length ? { resources } : {}),
    }
    return deliver(request.sink, { ...target, organizationId }, result)
  }
  return target.workspaceId
    ? withWorkspaceInvocationScope({ workspaceId: target.workspaceId, organizationId }, execute)
    : execute()
}

/**
 * Runs an engine that reads nothing of a workspace in an organization chat that names none,
 * admitted by the chat's own authority as the organization services are.
 */
export async function executeWorkspaceFreeAugmentation(
  invocation: AgentCliAugmentationInvocation,
  engine: WorkspaceFreeEngine,
  sink: AgentCliRequest['sink'],
  context: AgentCliExecutionContext
): Promise<AgentCliRawResult> {
  context.signal?.throwIfAborted()
  const target = {
    ...context,
    organizationId: context.chatOrganizationId ?? context.organizationId,
    workspaceId: undefined,
  }
  await authorizeOrganizationChat(target)
  context.signal?.throwIfAborted()
  const result = await withCopilotSpan(TraceSpan.CopilotCliInvoke, undefined, () =>
    engine(invocation.positionals, invocation.flags, { userId: context.userId })
  )
  context.signal?.throwIfAborted()
  return sink
    ? withCopilotSpan(TraceSpan.CopilotCliSink, undefined, () => deliver(sink, target, result))
    : result
}

async function authorizeOrganizationChat(target: AgentCliExecutionContext) {
  const trusted = requireTrustedOrganizationCopilotContext(target)
  await authorizeOrganizationChatDelegation.execute({
    principal: createTrustedOrganizationCopilotPrincipal(
      { ...trusted, delegationId: trusted.toolCallId },
      { audience: 'sim:workspaces', ttlMs: COPILOT_APPLICATION_DELEGATION_TTL_MS }
    ),
  })
}

/** Writes the result to the sink, if the request names one, in the chat's workbench. */
async function deliver(
  sink: AgentCliRequest['sink'],
  target: AgentCliExecutionContext,
  result: AgentCliRawResult
): Promise<AgentCliRawResult> {
  const { sessionKey, files } = prepareCliSession(target)
  return sink ? applySink(sink, sessionKey, result, target.signal, files?.observeOutput) : result
}
