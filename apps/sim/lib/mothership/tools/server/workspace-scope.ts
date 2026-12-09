import { OrchestrationError } from '@/lib/core/orchestration/types'
import { requireTrustedCopilotExecutionContext } from '@/lib/mothership/auth/application-delegation'
import {
  assertServerToolNotAborted,
  type ServerToolContext,
} from '@/lib/mothership/tools/server/base-tool'

interface CopilotWorkspaceScopeContext {
  workspaceId?: string
}

/**
 * Returns the execution workspace only. Model-provided workspace ids may assert the same value,
 * but can never select a different workspace or trigger a default-workspace fallback.
 */
export function requireCopilotWorkspace(
  context: CopilotWorkspaceScopeContext | undefined,
  assertedWorkspaceId?: string
): string {
  if (!context?.workspaceId) {
    throw new OrchestrationError('validation', 'Copilot execution workspace is required')
  }
  if (assertedWorkspaceId && assertedWorkspaceId !== context.workspaceId) {
    throw new OrchestrationError(
      'validation',
      'Workspace ID does not match the Copilot execution workspace'
    )
  }
  return context.workspaceId
}

/**
 * Returns the trusted invocation's workspace. An input workspace id that names another workspace
 * reads as not found, so a tool cannot probe workspaces outside its invocation.
 */
export function requireInvocationWorkspace(
  input: { workspaceId?: string },
  context?: ServerToolContext
): string {
  const trusted = requireTrustedCopilotExecutionContext(context)
  if (input.workspaceId && input.workspaceId !== trusted.workspaceId)
    throw new OrchestrationError('not_found', 'Workspace not found in this invocation')
  assertServerToolNotAborted(context)
  return trusted.workspaceId
}
