import { type Principal, resolvePrincipalExecutionActorUserId } from '@sim/auth/principal'
import type { WorkspaceDelegationPolicy } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { McpServerContext } from '@/lib/mcp/application/context'
import type { McpCredentialIdentity } from '@/lib/mcp/types'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'

export const MCP_SERVER_DELEGATION_AUDIENCE = 'sim:mcp-servers'

export const mcpServerDelegationPolicy = {
  audience: MCP_SERVER_DELEGATION_AUDIENCE,
  isWithinScope: () => true,
} as const satisfies WorkspaceDelegationPolicy<{
  workspaceId: string
  workspaceOrganizationId: string | null
  allowPersonalApiKeys: boolean
}>

export const mcpServerExecutionDelegationPolicy = {
  audience: MCP_SERVER_DELEGATION_AUDIENCE,
  isWithinScope: (
    principal: Extract<Principal, { kind: 'delegated' }>,
    context: McpServerContext
  ) =>
    principal.serviceId === 'copilot' || principal.resourceScope?.mcpServerId === context.server.id,
} satisfies WorkspaceDelegationPolicy<McpServerContext>

/**
 * The identity an MCP operation connects as.
 *
 * A run no Sim user started connects as its execution actor, the workspace's billing account, which
 * authorizes the workspace secrets the server may use. Its personal secrets are never lent: any
 * member with write access can edit the server's headers and so receive them.
 *
 * The principal that started the run decides, not the executor delegation's `governedSubject`:
 * catalog listing binds that one permissively, because listing is not authorization.
 */
export function requireMcpCredentialIdentity(principal: Principal): McpCredentialIdentity {
  const userId = resolvePrincipalExecutionActorUserId(principal)
  if (!userId) {
    throw new OrchestrationError(
      'forbidden',
      'MCP servers are reached with a user\u2019s own credentials, and this run has none'
    )
  }
  const initiator =
    principal.kind === 'delegated' && principal.serviceId === 'executor'
      ? principal.delegationContext?.principal
      : principal
  return { userId, workspaceSecretsOnly: !principalHoldsGrants(initiator, userId) }
}
