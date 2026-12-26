import { isDeepStrictEqual } from 'node:util'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import type { AssistantActionBinding } from '@sim/db/schema'
import { assistantActionOperations } from '@/lib/assistant-actions/application/operations'
import { recordProjectedUseCaseAuditEntries } from '@/lib/core/application'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { parseCustomMcpToolId } from '@/lib/credential-groups/managed-mcp-connectors'
import { ManagedMcpCredentialError } from '@/lib/credentials/managed-mcp'
import {
  customMcpArgumentsHash,
  type CustomMcpCallBinding,
  runCustomMcpCall,
} from '@/lib/custom-mcp/call'
import { createCustomMcpConnection } from '@/lib/custom-mcp/connection'
import {
  mcpToolAudit,
  transformToolResult,
  validateToolArguments,
} from '@/lib/mcp/application/execute-tool'
import type { McpToolResult } from '@/lib/mcp/types'

interface RunCustomMcpToolInput {
  organizationId: string
  toolId: string
  args: Record<string, unknown>
  /** What the durable call was admitted with. */
  binding: AssistantActionBinding
  /** The person allowed this exact call, from the call's own record. */
  approved: boolean
  signal?: AbortSignal
}

type RunCustomMcpToolResult =
  { success: true; output: unknown } | { success: false; error: string; output?: unknown }

function approvedBinding(
  { credentialId, effect, operationVersion, customMcp }: AssistantActionBinding,
  toolName: string,
  args: Record<string, unknown>
): CustomMcpCallBinding {
  if (!customMcp) throw new Error('A custom source call was admitted without its binding')
  return {
    ...customMcp,
    credentialId,
    effect,
    toolName,
    toolRevision: operationVersion,
    argumentsHash: customMcpArgumentsHash(args),
  }
}

function repeats(text: string, structured: unknown): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(text), structured)
  } catch {
    return false
  }
}

/** Servers often repeat a structured answer as text, which would count twice against the limit. */
function withoutRepeatedText(result: McpToolResult): McpToolResult {
  const { structuredContent, content } = result
  if (structuredContent === undefined || !content) return result
  return {
    ...result,
    content: content.filter(
      ({ type, text }) => type !== 'text' || !repeats(text ?? '', structuredContent)
    ),
  }
}

/**
 * The server read the call and turned it down, so it did not run. The client raises the same
 * errors for an answer that breaks the tool's declared output, which only a call that ran gives.
 */
const wasRejected = (error: unknown, declaresOutput: boolean) =>
  !declaresOutput &&
  error instanceof McpError &&
  [ErrorCode.InvalidParams, ErrorCode.InvalidRequest, ErrorCode.MethodNotFound].some(
    (code) => code === error.code
  )

/**
 * Runs one admitted Assistant call on the person's own connection to a custom source. The tools
 * are listed again first, so a changed tool is used as it is now and a missing one is refused.
 */
export const runCustomMcpTool = defineAuthorizedOrganizationUseCase({
  operation: assistantActionOperations.runCustomMcpTool,
  async execute({
    principal,
    input,
    context,
    request,
  }: OrganizationUseCaseContext<RunCustomMcpToolInput>): Promise<RunCustomMcpToolResult> {
    const { args, binding, signal } = input
    const toolName = parseCustomMcpToolId(input.toolId)?.toolName
    if (!toolName) throw new OrchestrationError('not_found', 'This tool does not exist.')
    const connection = createCustomMcpConnection({
      organizationId: context.organizationId,
      userId: context.userId,
      credentialId: binding.credentialId,
      signal,
      signInChanged: () =>
        new OrchestrationError('conflict', 'Your connection changed. Make this call again.'),
    })
    let sent = false
    let declaresOutput = false
    try {
      const outcome = await runCustomMcpCall({
        call: {
          organizationId: context.organizationId,
          userId: context.userId,
          credentialId: binding.credentialId,
          toolName,
          args,
          surface: 'assistant',
        },
        approved: input.approved ? approvedBinding(binding, toolName, args) : undefined,
        listTools: connection.refreshTools,
        async send(checked, current) {
          connection.requireSameSignIn(current)
          const tool = (await connection.tools()).find(({ name }) => name === toolName)
          if (!tool)
            throw new OrchestrationError('forbidden', 'This tool is not available to your account.')
          validateToolArguments({ inputSchema: { type: 'object', ...tool.inputSchema } }, checked)
          signal?.throwIfAborted()
          let status: 'succeeded' | 'failed' = 'failed'
          declaresOutput = tool.outputSchema !== undefined
          sent = true
          try {
            const result = await connection.call({ name: toolName, arguments: checked }, { signal })
            if (!result.isError) status = 'succeeded'
            return result
          } finally {
            const entry = mcpToolAudit({
              targetId: binding.credentialId,
              serverId: current.serverId,
              toolName,
              status,
            })
            recordProjectedUseCaseAuditEntries(
              assistantActionOperations.runCustomMcpTool,
              null,
              principal,
              request,
              [{ ...entry, metadata: { ...entry.metadata, effect: current.effect } }],
              context.organizationId
            )
          }
        },
      })
      if (outcome.status === 'needs_approval')
        return {
          success: false,
          error:
            'This tool changed, so it needs approval before it runs. Search for it again, then make the call again.',
        }
      const result = transformToolResult(outcome.result)
      if (!result.success || 'checked' in result)
        return { success: false, error: 'error' in result ? result.error : 'Tool execution failed' }
      return { success: true, output: withoutRepeatedText(result.output) }
    } catch (error) {
      if (sent && binding.effect === 'write' && !wasRejected(error, declaresOutput)) {
        const message =
          'The call was sent, but its result could not be confirmed. It may have taken effect: check the source before trying again.'
        return {
          success: false,
          error: message,
          output: { error: message, outcomeUnknown: true, doNotRetry: true },
        }
      }
      if (error instanceof ManagedMcpCredentialError && error.statusCode !== 500)
        throw new OrchestrationError('forbidden', 'Reconnect your account to use this source.', {
          cause: error,
        })
      if (error instanceof McpError)
        return {
          success: false,
          error: `The source could not complete this call: ${error.message}`,
        }
      throw error
    } finally {
      await connection.close()
    }
  },
})
