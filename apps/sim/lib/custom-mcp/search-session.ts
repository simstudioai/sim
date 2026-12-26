import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import type { ManagedMcpToolSnapshot } from '@sim/db/schema'
import { truncate } from '@sim/utils/string'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { createConcurrencyLimit } from '@/lib/core/utils/concurrency'
import {
  loadCustomMcpRuntimeCredential,
  ManagedMcpCredentialError,
} from '@/lib/credentials/managed-mcp'
import { runCustomMcpCall } from '@/lib/custom-mcp/call'
import type { CustomSearchCall } from '@/lib/custom-mcp/search-engine'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { managedMcpPayload } from '@/lib/knowledge/live/managed-mcp-payload'
import { withSearchRequestDiagnostics } from '@/lib/knowledge/search/diagnostics'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import { mcpService } from '@/lib/mcp/service'
import { compileMcpToolSchema } from '@/lib/mcp/tool-schema'
import { toManagedMcpToolSnapshots } from '@/lib/mcp/tool-snapshot'
import type { McpToolResult } from '@/lib/mcp/types'

const CALLS_AT_ONCE = 3
const CALL_TIMEOUT_MS = 10_000
const CALLS_PER_SEARCH = 12
const SERVER_MESSAGE_CHARACTERS = 1000

export interface CustomMcpSearchSession {
  /** The tools the server lists for this account now. */
  tools(): Promise<ManagedMcpToolSnapshot[]>
  call: CustomSearchCall
  close(): Promise<void>
}

const grantKey = (grantedAt: string | null, oauthConfigVersion: number | null) =>
  `${grantedAt}:${oauthConfigVersion}`

const textBlocks = (result: McpToolResult) =>
  (result.content ?? []).flatMap((block) =>
    block.type === 'text' && block.text ? [block.text] : []
  )

/** The parsed answer. Some servers send one JSON text block per record, which reads as a list. */
function payloadOf(result: McpToolResult): unknown {
  try {
    /** Nothing to send is how a server that sends one block per record says it found none. */
    if (!result.isError && result.structuredContent === undefined && result.content?.length === 0)
      return []
    const payload = managedMcpPayload(result, 'This source')
    const blocks = result.structuredContent === undefined ? textBlocks(result) : []
    if (blocks.length < 2) return payload
    try {
      return blocks.map((block) => JSON.parse(block))
    } catch {
      return payload
    }
  } catch (error) {
    if (!(error instanceof NativeSearchError) || !result.isError) throw error
    throw new NativeSearchError(
      error.status,
      error.message,
      error.retryAfterSeconds,
      error.httpStatus,
      error.diagnosticCode,
      [truncate(textBlocks(result).join('\n'), SERVER_MESSAGE_CHARACTERS)]
    )
  }
}

/** What a failed call means to a search, keeping the reason a person or Mothership can act on. */
function callFailure(error: unknown): unknown {
  if (error instanceof NativeSearchError) return error
  if (error instanceof ManagedMcpCredentialError && error.statusCode !== 500)
    return new NativeSearchError('reconnect', 'Reconnect your account to search this source.')
  if (error instanceof OrchestrationError)
    return new NativeSearchError(
      'unavailable',
      error.message,
      undefined,
      undefined,
      'mcp_tool_unavailable'
    )
  /** The call fit the tool's own schema, so this is about these values or the answer. */
  if (error instanceof McpError && error.code === ErrorCode.InvalidParams)
    return new NativeSearchError(
      'unavailable',
      'The tool could not complete this call.',
      undefined,
      undefined,
      'mcp_tool_error',
      [truncate(error.message, SERVER_MESSAGE_CHARACTERS)]
    )
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout)
    return new NativeSearchError('timeout', 'This source took too long to answer.')
  return error
}

/**
 * A person's own connection to a custom source, for the read tools an admin added. Every call goes
 * through {@link runCustomMcpCall}, so a tool turned off or blocked meanwhile is refused.
 */
export async function openCustomMcpSearchSession(input: {
  organizationId: string
  userId: string
  credentialId: string
  surface: 'search' | 'setup' | 'setup_call'
  signal: AbortSignal
  /** Searches this session serves; each has its own number of calls. */
  searches?: number
}): Promise<CustomMcpSearchSession> {
  const { organizationId, userId, credentialId, surface, signal } = input
  /** The sign-in the session opened with; its token must not outlive a newer one. */
  let grant: string | undefined
  const requireSameGrant = (current: string) => {
    grant ??= current
    if (grant !== current)
      throw new NativeSearchError(
        'unavailable',
        'Your connection changed during this search. Search again.'
      )
  }
  const load = async () => {
    const runtime = await loadCustomMcpRuntimeCredential({ organizationId, userId, credentialId })
    requireSameGrant(grantKey(runtime.grantedAt.toISOString(), runtime.oauthConfigVersion))
    return runtime
  }
  const closed = new AbortController()
  const open = async () => {
    const runtime = await load()
    return mcpService.openManagedMcpSession(
      runtime.mcpServerId,
      runtime.scope,
      {
        credentialId,
        initialProvider: await createManagedMcpAuthProvider(runtime),
        loadProvider: async () => createManagedMcpAuthProvider(await load()),
      },
      AbortSignal.any([signal, closed.signal])
    )
  }
  let session: ReturnType<typeof open> | undefined
  let listing: Promise<ManagedMcpToolSnapshot[]> | undefined
  const connected = () => (session ??= open())
  const tools = () =>
    (listing ??= connected()
      .then((client) =>
        client.listTools(AbortSignal.any([signal, closed.signal]), { requireComplete: true })
      )
      .then(toManagedMcpToolSnapshots))
  const inputChecks = new Map<string, ReturnType<typeof compileMcpToolSchema>>()
  const inputCheck = async (toolName: string) => {
    const known = inputChecks.get(toolName)
    if (known) return known
    const tool = (await tools()).find(({ name }) => name === toolName)
    if (!tool) return undefined
    const check = compileMcpToolSchema({ type: 'object', ...tool.inputSchema })
    inputChecks.set(toolName, check)
    return check
  }
  const slot = createConcurrencyLimit(CALLS_AT_ONCE)
  const budget = CALLS_PER_SEARCH * Math.min(4, Math.max(1, input.searches ?? 1))
  let calls = 0
  return {
    tools: () =>
      tools().catch((error: unknown) => {
        throw callFailure(error)
      }),
    call: (toolName, args, options) =>
      withSearchRequestDiagnostics({ transport: 'mcp' }, () =>
        slot(async () => {
          const signals = [signal, closed.signal, ...(options?.signal ? [options.signal] : [])]
          const requestSignal = AbortSignal.any(signals)
          requestSignal.throwIfAborted()
          if (++calls > budget)
            throw new NativeSearchError(
              'unavailable',
              'This search needed too many calls. Narrow it.',
              undefined,
              undefined,
              'request_budget_exceeded'
            )
          try {
            const outcome = await runCustomMcpCall({
              call: { organizationId, userId, credentialId, toolName, args, surface },
              listTools: tools,
              async send(checked, { grantedAt, oauthConfigVersion }) {
                requireSameGrant(grantKey(grantedAt, oauthConfigVersion))
                const accepts = await inputCheck(toolName)
                if (!accepts?.(checked)) {
                  if (options?.ordinary && accepts?.(options.ordinary))
                    throw new NativeSearchError(
                      'unavailable',
                      'This source cannot search for these words. Try others.'
                    )
                  throw new NativeSearchError(
                    'unavailable',
                    `${toolName} no longer takes what Search sends it.`,
                    undefined,
                    undefined,
                    'mcp_schema_incompatible'
                  )
                }
                return payloadOf(
                  await (
                    await connected()
                  ).callTool(
                    { name: toolName, arguments: checked },
                    { signal: requestSignal, timeoutMs: CALL_TIMEOUT_MS }
                  )
                )
              },
            })
            if (outcome.status !== 'completed') throw new Error('A search call cannot ask first')
            return outcome.result
          } catch (error) {
            throw callFailure(error)
          }
        })
      ),
    async close() {
      closed.abort()
      await (await session?.catch(() => undefined))?.disconnect()
    },
  }
}
