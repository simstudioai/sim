import { AuditAction, AuditResourceType } from '@sim/audit'
import { resolvePrincipalSubject } from '@sim/auth/principal'
import {
  capabilityGovernedPrincipalSubject,
  defineAuthorizedWorkspaceUseCase,
  recordProjectedUseCaseAuditEntries,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { requireCredentialGroupCredentialAccess } from '@/lib/credential-groups/application/authorization'
import { managedMcpCredentialDelegationPolicy } from '@/lib/credentials/application/authorization'
import { credentialOperations } from '@/lib/credentials/application/operations'
import {
  loadManagedMcpCredentialApplicationContext,
  loadManagedMcpRuntimeCredential,
  saveManagedMcpToolSnapshot,
} from '@/lib/credentials/managed-mcp'
import { serializeCallChain, SIM_VIA_HEADER } from '@/lib/execution/call-chain'
import {
  checkedMcpToolCall,
  coerceToolArguments,
  type ExecuteMcpToolResult,
  mcpToolAudit,
  transformToolResult,
  validateToolArguments,
} from '@/lib/mcp/application/execute-tool'
import { loadManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import {
  loadMcpOperationAccess,
  requireMcpOperationAccess,
} from '@/lib/mcp/application/operation-access'
import { mcpService } from '@/lib/mcp/service'
import { toManagedMcpToolSnapshots } from '@/lib/mcp/tool-snapshot'
import type { McpTool, McpToolCall, McpToolResult, McpToolSchema } from '@/lib/mcp/types'
import { assertWorkspaceCapability } from '@/lib/permission-groups/capability-assertions'

export interface ExecuteManagedMcpToolInput {
  workspaceId: string
  credentialId: string
  assertedServerId?: string
  toolName: string
  arguments?: Record<string, unknown>
  callChain?: string[]
  timeoutMs?: number
  signal?: AbortSignal
  /**
   * Authorize, discover and validate the call as a live one would, then stop before sending it,
   * writing nothing a live call reads: no server health, tool cache or tool snapshot.
   */
  checkOnly?: boolean
}

function requireToolSchema(value: unknown): McpToolSchema {
  if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'object') {
    throw new OrchestrationError('validation', 'Managed MCP tool schema is invalid')
  }
  return value as McpToolSchema
}

export const executeManagedMcpToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: credentialOperations.useManagedMcp,
  resolveContext: async ({ input }: { input: ExecuteManagedMcpToolInput }) => {
    const context = await loadManagedMcpCredentialApplicationContext(
      input.credentialId,
      input.workspaceId
    )
    if (!context) throw new OrchestrationError('not_found', 'Managed MCP connection not found')
    if (context.workspaceId !== input.workspaceId) {
      throw new OrchestrationError('not_found', 'Managed MCP connection not found')
    }
    return context
  },
  authorizationOptions: { delegation: managedMcpCredentialDelegationPolicy },
  async authorizeResource({ principal, context, resourcePolicy }) {
    /** Only a run a person stands behind is held to it; unattended runs never were. */
    if (resolvePrincipalSubject(principal)?.kind === 'sim_user') {
      const { capabilityGovernedUserId, capabilityGovernedHoldsGrants } =
        capabilityGovernedPrincipalSubject(principal)
      if (capabilityGovernedUserId)
        await assertWorkspaceCapability(
          capabilityGovernedUserId,
          context.workspaceId,
          'integrations.manage',
          {
            grants: capabilityGovernedHoldsGrants,
            organizationId: context.workspaceOrganizationId,
          }
        )
    }
    await requireCredentialGroupCredentialAccess(principal, context, resourcePolicy)
  },
  async execute({ principal, input, context }): Promise<ExecuteMcpToolResult> {
    input.signal?.throwIfAborted()
    const runtime = await loadManagedMcpRuntimeCredential(context.credentialId, context.workspaceId)
    if (
      runtime.mcpServerId !== context.mcpServerId ||
      runtime.credentialId !== context.credentialId
    )
      throw new OrchestrationError('forbidden', 'Managed MCP credential binding changed')
    const allowed = await loadMcpOperationAccess(
      principal,
      {
        workspaceId: context.workspaceId,
        serverId: runtime.mcpServerId,
        connectionId: runtime.credentialId,
        assertedServerId: input.assertedServerId,
      },
      'execute'
    )
    const call = {
      principal,
      workspaceId: context.workspaceId,
      targetId: runtime.credentialId,
      name: input.toolName,
    }
    requireMcpOperationAccess(allowed, call)
    const tools = await mcpService.discoverManagedMcpTools(
      runtime.mcpServerId,
      runtime.scope,
      {
        credentialId: runtime.credentialId,
        loadProvider: () => loadManagedMcpAuthProvider(runtime.credentialId, runtime.workspaceId),
      },
      input.signal,
      { requireComplete: true }
    )
    if (!input.checkOnly)
      await saveManagedMcpToolSnapshot(
        runtime.credentialId,
        toManagedMcpToolSnapshots(tools),
        runtime.oauthConfigVersion,
        runtime.grantedAt
      )
    const discovered = tools.find((tool) => tool.name === input.toolName)
    if (!discovered) {
      throw new OrchestrationError('not_found', 'Tool not found on the managed MCP connection')
    }
    const tool: McpTool = {
      name: discovered.name,
      ...(discovered.description ? { description: discovered.description } : {}),
      inputSchema: requireToolSchema(discovered.inputSchema),
      ...(discovered.outputSchema ? { outputSchema: discovered.outputSchema } : {}),
      ...(discovered.annotations ? { annotations: discovered.annotations } : {}),
      serverId: runtime.credentialId,
      serverName: runtime.mcpServerName,
    }
    const args =
      allowed.argumentsMode === 'generated'
        ? coerceToolArguments(tool, { ...input.arguments })
        : { ...input.arguments }
    validateToolArguments(tool, args)
    const toolCall: McpToolCall = { name: input.toolName, arguments: args }
    const extraHeaders =
      input.callChain && input.callChain.length > 0
        ? { [SIM_VIA_HEADER]: serializeCallChain(input.callChain) }
        : undefined
    const current = await loadManagedMcpRuntimeCredential(context.credentialId, context.workspaceId)
    if (
      current.mcpServerId !== runtime.mcpServerId ||
      current.oauthConfigVersion !== runtime.oauthConfigVersion ||
      current.grantedAt.getTime() !== runtime.grantedAt.getTime()
    ) {
      throw new OrchestrationError('forbidden', 'Managed MCP credential changed during discovery')
    }
    const currentAccess = await loadMcpOperationAccess(
      principal,
      {
        workspaceId: context.workspaceId,
        serverId: current.mcpServerId,
        connectionId: current.credentialId,
        assertedServerId: input.assertedServerId,
      },
      'execute'
    )
    requireMcpOperationAccess(currentAccess, call)
    await requireCredentialGroupCredentialAccess(
      principal,
      context,
      credentialOperations.useManagedMcp.resourcePolicy
    )
    if (input.checkOnly) return checkedMcpToolCall(tool)
    let status: 'succeeded' | 'failed' = 'failed'
    let providerResult: McpToolResult
    try {
      providerResult = await mcpService.executeManagedMcpTool({
        connectionId: runtime.credentialId,
        serverId: runtime.mcpServerId,
        scope: runtime.scope,
        toolCall,
        extraHeaders,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
        loadAuthProvider: () =>
          loadManagedMcpAuthProvider(context.credentialId, context.workspaceId),
      })
      if (!providerResult.isError) status = 'succeeded'
    } finally {
      recordProjectedUseCaseAuditEntries(
        credentialOperations.useManagedMcp,
        context.workspaceId,
        principal,
        undefined,
        [
          mcpToolAudit({
            targetId: runtime.credentialId,
            serverId: runtime.mcpServerId,
            toolName: input.toolName,
            status,
          }),
        ]
      )
    }
    input.signal?.throwIfAborted()
    return transformToolResult(providerResult)
  },
  projectAudit: ({ input, context, result }) =>
    'checked' in result
      ? []
      : {
          action: AuditAction.CREDENTIAL_ACCESSED,
          resourceType: AuditResourceType.CREDENTIAL,
          resourceId: context.credentialId,
          description: `Executed managed MCP tool ${input.toolName}`,
          metadata: {
            credentialType: 'managed_mcp',
            mcpServerId: context.mcpServerId,
            toolName: input.toolName,
          },
        },
})
