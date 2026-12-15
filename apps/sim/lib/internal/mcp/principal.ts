import type { Principal } from '@sim/auth/principal'
import {
  bindCopilotWorkspaceOperation,
  type NestedResourceScope,
} from '@/lib/core/application/copilot-workspace-invocation'
import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import { TOOL_EXECUTION_DELEGATION_AUDIENCE } from '@/lib/tool-execution/application/authorization'

/**
 * The principal an MCP operation runs as outside Chat's tool loop: the tools API's caller, with a
 * Copilot invocation bound to this MCP audience and target, or else the run's executor delegation.
 */
export async function resolveMcpOperationPrincipal(
  context: InternalToolOperationContext,
  audience: string,
  resourceScope: NestedResourceScope
): Promise<Principal> {
  const caller = context.callerPrincipal
  if (!caller || context.executorDelegationOrigin) {
    return createExecutorPrincipalFromExecutionContext({ context, audience, resourceScope })
  }
  return bindCopilotWorkspaceOperation(
    caller,
    context.workspaceId ?? '',
    [TOOL_EXECUTION_DELEGATION_AUDIENCE],
    { delegationAudience: audience },
    resourceScope
  )
}
