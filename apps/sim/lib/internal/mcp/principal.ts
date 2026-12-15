import type { Principal } from '@sim/auth/principal'
import type { NestedResourceScope } from '@/lib/core/application/copilot-workspace-invocation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'

/**
 * The principal an MCP operation runs as outside Chat's tool loop: the person the tools API
 * authorized, or else the run's executor delegation.
 *
 * A Copilot caller is refused. Its CLI reaches the tools API as a plain workspace invocation even
 * from a Mothership block inside a workflow run, and a Copilot principal is not held to that block's
 * saved MCP servers and operations, so admitting it would let a workflow reach any server.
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
  if (caller.kind === 'delegated') {
    throw new OrchestrationError(
      'forbidden',
      'MCP operations through the tools API run only with a personal API key or sign-in'
    )
  }
  return caller
}
