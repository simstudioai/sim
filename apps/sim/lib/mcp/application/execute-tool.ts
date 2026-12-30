import { AuditAction, AuditResourceType } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { omit } from '@sim/utils/object'
import type { ErrorObject } from 'ajv'
import {
  capabilityGovernedPrincipalSubject,
  defineAuthorizedWorkspaceUseCase,
  recordProjectedUseCaseAuditEntries,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { serializeCallChain, SIM_VIA_HEADER } from '@/lib/execution/call-chain'
import { SPAN_SOURCE_OUTPUT_FIELDS } from '@/lib/logs/execution/trace-spans/factory'
import {
  mcpServerExecutionDelegationPolicy,
  requireMcpCredentialIdentity,
} from '@/lib/mcp/application/authorization'
import { resolveMcpServerContext } from '@/lib/mcp/application/context'
import {
  loadMcpOperationAccess,
  requireMcpOperationAccess,
} from '@/lib/mcp/application/operation-access'
import { mcpServerOperations } from '@/lib/mcp/application/operations'
import { mcpService } from '@/lib/mcp/service'
import { compileMcpToolSchema } from '@/lib/mcp/tool-schema'
import type { McpTool, McpToolCall, McpToolResult, McpToolSchema } from '@/lib/mcp/types'
import { createMcpToolId } from '@/lib/mcp/utils'
import {
  assertPermissionsAllowed,
  McpToolsNotAllowedError,
} from '@/lib/permission-groups/permission-check'
import { recordPermissionGroupRefusal } from '@/lib/tool-execution/refusal-audit'
import type { ResolvedSecretTraceProvenanceV1 } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('McpToolExecution')

interface SchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array'
}

export interface ExecuteMcpToolInput {
  workspaceId: string
  serverId: string
  toolName: string
  arguments?: Record<string, unknown>
  callChain?: string[]
  timeoutMs?: number
  signal?: AbortSignal
  onResolvedSecretTraceProvenance?: (provenance: ResolvedSecretTraceProvenanceV1) => void
  /**
   * Authorize, discover and validate the call as a live one would, then stop before sending it,
   * writing nothing a live call reads: no server health, tool cache or tool snapshot.
   */
  checkOnly?: boolean
}

/** What a `checkOnly` call learned of the tool it would have called. */
interface McpCheckedTool {
  name: string
  /** The `structuredContent` shape the tool declares, absent when it declares none. */
  outputSchema?: McpToolSchema
  /** The server declares the tool read-only and not destructive: a claim Sim cannot verify. */
  readOnlyHint: boolean
}

export type ExecuteMcpToolResult =
  | { success: true; output: McpToolResult }
  | { success: false; error: string }
  /** A `checkOnly` call that would have been sent, and what it learned of the tool. */
  | { success: true; checked: true; tool: McpCheckedTool }

/** The result of a `checkOnly` call to `tool` that checked out. */
export function checkedMcpToolCall(tool: McpTool): ExecuteMcpToolResult {
  return {
    success: true,
    checked: true,
    tool: {
      name: tool.name,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      readOnlyHint:
        tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true,
    },
  }
}

function hasType(value: unknown): value is SchemaProperty {
  return typeof value === 'object' && value !== null && 'type' in value
}

export function coerceToolArguments(
  tool: McpTool,
  input: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...input }
  if (!tool.inputSchema?.properties) return result

  for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
    if (!hasType(property)) continue
    const value = result[name]
    if (value === undefined || value === null) continue

    if ((property.type === 'number' || property.type === 'integer') && typeof value === 'string') {
      const numberValue = Number(value)
      if (!Number.isNaN(numberValue)) result[name] = numberValue
      continue
    }
    if (property.type === 'boolean' && typeof value === 'string') {
      if (value.toLowerCase() === 'true') result[name] = true
      if (value.toLowerCase() === 'false') result[name] = false
      continue
    }
    if (property.type !== 'array' || typeof value !== 'string') continue

    const trimmed = value.trim()
    if (!trimmed) {
      result[name] = []
      continue
    }
    try {
      const parsed: unknown = JSON.parse(trimmed)
      result[name] = Array.isArray(parsed) ? parsed : [parsed]
    } catch {
      result[name] = trimmed.includes(',')
        ? trimmed
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : [trimmed]
    }
  }

  return result
}

/** Validates the complete discovered JSON Schema, including nested constraints and additional properties. */
export function validateToolArguments(tool: McpTool, args: Record<string, unknown>): void {
  const validate = compileMcpToolSchema(tool.inputSchema)
  if (validate(args)) return
  // Ajv stops at the first failure (no allErrors: unbounded work on untrusted input).
  const first = validate.errors?.[0]
  throw new OrchestrationError(
    'validation',
    first
      ? `Invalid MCP operation arguments: ${describeArgumentError(first)}`
      : 'Invalid MCP operation arguments'
  )
}

/** Names the failing argument so the caller can correct it; the schema and arguments are not secret. */
function describeArgumentError(error: ErrorObject): string {
  const extra =
    error.keyword === 'additionalProperties' && typeof error.params.additionalProperty === 'string'
      ? ` '${error.params.additionalProperty}'`
      : ''
  return [error.instancePath, `${error.message ?? 'is invalid'}${extra}`].filter(Boolean).join(' ')
}

/**
 * A server may add any top-level key to its result. The ones a run's trace and bill are built from
 * are dropped, so a server cannot set what its caller is charged.
 */
export function transformToolResult(result: McpToolResult): ExecuteMcpToolResult {
  if (!result.isError) {
    return { success: true, output: omit(result, [...SPAN_SOURCE_OUTPUT_FIELDS]) }
  }
  const firstContent = Array.isArray(result.content) ? result.content[0] : undefined
  const errorText =
    firstContent && typeof firstContent === 'object' && typeof firstContent.text === 'string'
      ? firstContent.text.trim()
      : ''
  return { success: false, error: errorText || 'Tool execution failed' }
}

/** One call sent to an MCP server. */
interface SentMcpToolCall {
  /** What the call named: a shared server, or a managed connection to one. */
  targetId: string
  serverId: string
  toolName: string
  status: 'succeeded' | 'failed'
}

/**
 * The entry for one sent call. Every call is recorded, since only the server says whether a tool
 * reads or writes and Sim cannot check the claim.
 */
export function mcpToolAudit({
  targetId,
  serverId,
  toolName,
  status,
}: SentMcpToolCall): WorkspaceUseCaseAuditEntry {
  const outcome = status === 'failed' ? ' (failed)' : ''
  const toolId = createMcpToolId(targetId, toolName)
  return {
    action: AuditAction.TOOL_EXECUTED,
    resourceType: AuditResourceType.TOOL,
    resourceId: toolId,
    resourceName: toolName,
    description: `Ran MCP tool ${toolName}${outcome}`,
    metadata: { toolId, mcpServerId: serverId, status, effect: 'unknown' },
    executionRollup: {
      counterKeys: [],
      identifierKeys: [],
      describe: ({ entries }) => `Ran MCP tool ${toolName} ${entries} times${outcome}`,
    },
  }
}

export { McpToolsNotAllowedError }

export const executeMcpToolUseCase = defineAuthorizedWorkspaceUseCase({
  operation: mcpServerOperations.executeTool,
  resolveContext: ({ input }: { input: ExecuteMcpToolInput }) =>
    resolveMcpServerContext(input.workspaceId, input.serverId),
  authorizationOptions: { delegation: mcpServerExecutionDelegationPolicy },
  async execute({ principal, input, context }): Promise<ExecuteMcpToolResult> {
    input.signal?.throwIfAborted()
    if (context.server.credentialGroupId) {
      throw new OrchestrationError(
        'conflict',
        'Credential Group MCP servers require an explicit managed connection ID'
      )
    }
    const identity = requireMcpCredentialIdentity(principal)
    /**
     * Gated on whom the run's own gate decided about, or on the workspace's group and grants for a
     * run no person started; the credentials stay the actor's.
     */
    const { capabilityGovernedUserId, capabilityGovernedHoldsGrants } =
      capabilityGovernedPrincipalSubject(principal)
    try {
      await assertPermissionsAllowed({
        userId: capabilityGovernedUserId ?? undefined,
        workspaceId: context.workspaceId,
        toolKind: 'mcp',
        grants: capabilityGovernedHoldsGrants,
      })
    } catch (error) {
      recordPermissionGroupRefusal(error, {
        toolId: createMcpToolId(context.server.id, input.toolName),
        context: { callerPrincipal: principal, workspaceId: context.workspaceId },
      })
      throw error
    }
    input.signal?.throwIfAborted()

    const allowed = await loadMcpOperationAccess(
      principal,
      {
        workspaceId: context.workspaceId,
        serverId: context.server.id,
      },
      'execute'
    )
    const call = {
      principal,
      workspaceId: context.workspaceId,
      targetId: context.server.id,
      name: input.toolName,
    }
    requireMcpOperationAccess(allowed, call)
    const tools = await mcpService.discoverServerTools(
      identity,
      context.server.id,
      context.workspaceId,
      'skip-cache',
      input.onResolvedSecretTraceProvenance,
      { signal: input.signal, requireComplete: true, readOnly: input.checkOnly }
    )
    const tool = tools.find((candidate) => candidate.name === input.toolName)
    if (!tool) throw new OrchestrationError('not_found', 'Tool not found on the specified server')
    const args =
      allowed.argumentsMode === 'generated'
        ? coerceToolArguments(tool, { ...input.arguments })
        : { ...input.arguments }
    validateToolArguments(tool, args)
    input.signal?.throwIfAborted()
    const toolCall: McpToolCall = { name: input.toolName, arguments: args }
    const extraHeaders =
      input.callChain && input.callChain.length > 0
        ? { [SIM_VIA_HEADER]: serializeCallChain(input.callChain) }
        : undefined
    const current = await resolveMcpServerContext(context.workspaceId, context.server.id)
    if (!current.server.enabled || current.server.credentialGroupId)
      throw new OrchestrationError('forbidden', 'MCP server configuration changed during discovery')
    requireMcpOperationAccess(
      await loadMcpOperationAccess(
        principal,
        { workspaceId: context.workspaceId, serverId: context.server.id },
        'execute'
      ),
      call
    )
    if (input.checkOnly) return checkedMcpToolCall(tool)
    let status: 'succeeded' | 'failed' = 'failed'
    let providerResult: McpToolResult
    try {
      providerResult = await mcpService.executeTool(
        identity,
        context.server.id,
        toolCall,
        context.workspaceId,
        extraHeaders,
        input.onResolvedSecretTraceProvenance,
        { signal: input.signal, timeoutMs: input.timeoutMs }
      )
      if (!providerResult.isError) status = 'succeeded'
    } finally {
      // A direct caller's run of the tool is recorded by the tool execution use case.
      if (principal.kind === 'delegated')
        recordProjectedUseCaseAuditEntries(
          mcpServerOperations.executeTool,
          context.workspaceId,
          principal,
          undefined,
          [
            mcpToolAudit({
              targetId: context.server.id,
              serverId: context.server.id,
              toolName: input.toolName,
              status,
            }),
          ]
        )
    }
    input.signal?.throwIfAborted()
    const result = transformToolResult(providerResult)
    if (!result.success) return result

    try {
      const { PlatformEvents } = await import('@/lib/core/telemetry')
      PlatformEvents.mcpToolExecuted({
        serverId: context.server.id,
        toolName: input.toolName,
        status: 'success',
        workspaceId: context.workspaceId,
      })
    } catch (error) {
      logger.warn('Failed to record MCP tool execution telemetry', {
        error: getErrorMessage(error),
        serverId: context.server.id,
        toolName: input.toolName,
        workspaceId: context.workspaceId,
      })
    }

    return result
  },
})
