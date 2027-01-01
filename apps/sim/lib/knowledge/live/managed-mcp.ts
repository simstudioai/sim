import { isRecordLike, toRecord } from '@sim/utils/object'
import { LRUCache } from 'lru-cache'
import type { ResourceOwner } from '@/lib/core/resource-scope'
import { MANAGED_MCP_CONNECTORS } from '@/lib/credential-groups/managed-mcp-connectors'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import {
  MANAGED_SEARCH_MCP_READ_TOOLS,
  MANAGED_SEARCH_MCP_REQUESTS_PER_SECOND,
  type ManagedSearchMcpProvider,
} from '@/lib/knowledge/live/managed-mcp-config'
import { managedMcpPayload } from '@/lib/knowledge/live/managed-mcp-payload'
import { loadOwnManagedMcpRuntime } from '@/lib/knowledge/live/mcp-accounts'
import { createRequestPacer } from '@/lib/knowledge/live/pacing'
import { withSearchRequestDiagnostics } from '@/lib/knowledge/search/diagnostics'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import { mcpService } from '@/lib/mcp/service'
import { compileMcpToolSchema } from '@/lib/mcp/tool-schema'
import type { McpTool } from '@/lib/mcp/types'

export interface ManagedSearchMcpClient {
  call(name: string, args: Record<string, unknown>): Promise<unknown>
  /** The connected MCP server, for providers whose links follow the configured host. */
  serverUrl?: string
  /** Resolves once the server's tools are known, which `hasTool` and `hasArgument` answer from. */
  listed?(): Promise<void>
  /** Optional provider features are used only when the current server advertises them. */
  hasTool?(name: string): boolean
  hasArgument?(name: string, path: string): boolean
  /** Calls this client may still make before its request budget refuses one. */
  remaining?(): number
}

interface ManagedSearchMcpClientOptions {
  /** Searches this client serves; each gets the request budget a separate client would have. */
  searches?: number
  /**
   * Opens without waiting for the tool list, so calls made meanwhile are sent alongside it. Their
   * answers are still used only once the list confirms the tool and its schema.
   */
  callWhileListing?: boolean
}

/**
 * One pace per connected account in this process, shared by every search and read on it, since
 * the provider limits the user rather than one connection. An evicted pace only restarts the
 * rolling second.
 */
const accountPacers = new LRUCache<string, ReturnType<typeof createRequestPacer>>({ max: 1000 })

function accountPacer(provider: ManagedSearchMcpProvider, credentialId: string) {
  const perSecond = MANAGED_SEARCH_MCP_REQUESTS_PER_SECOND[provider]
  if (perSecond === undefined) return undefined
  const key = `${provider}:${credentialId}`
  let pace = accountPacers.get(key)
  if (!pace) {
    pace = createRequestPacer(perSecond)
    accountPacers.set(key, pace)
  }
  return pace
}

/** Fixed provider, member grant, read allowlist, current schemas, and bounded calls share one owner. */
export async function createManagedSearchMcpClient(
  owner: ResourceOwner,
  userId: string,
  credentialId: string,
  provider: ManagedSearchMcpProvider,
  signal: AbortSignal,
  { searches = 1, callWhileListing = false }: ManagedSearchMcpClientOptions = {}
): Promise<ManagedSearchMcpClient & { close(): Promise<void> }> {
  signal.throwIfAborted()
  const label = MANAGED_MCP_CONNECTORS[provider].name
  const initial = await loadOwnManagedMcpRuntime(owner, userId, credentialId, provider)
  const loadCurrent = async () => {
    signal.throwIfAborted()
    const current = await loadOwnManagedMcpRuntime(owner, userId, credentialId, provider)
    if (
      current.mcpServerId !== initial.mcpServerId ||
      current.oauthConfigVersion !== initial.oauthConfigVersion ||
      current.grantedAt.getTime() !== initial.grantedAt.getTime()
    )
      throw new NativeSearchError('reconnect', `${label} connection changed. Search again.`)
    return current
  }
  const session = await mcpService.openManagedMcpSession(
    initial.mcpServerId,
    initial.scope,
    {
      credentialId,
      // The grant just loaded authenticates the connect; a challenge reloads it fresh.
      initialProvider: await createManagedMcpAuthProvider(initial),
      loadProvider: async () => createManagedMcpAuthProvider(await loadCurrent()),
    },
    signal
  )
  /** Closing cancels what is still in flight, so an unused early request isn't logged as a failure. */
  const closed = new AbortController()
  const requestSignal = AbortSignal.any([signal, closed.signal])
  const allowed: readonly string[] = MANAGED_SEARCH_MCP_READ_TOOLS[provider]
  let byName: Map<string, McpTool> | undefined
  /** The list and every call take a slot; only the connect itself is unpaced. */
  const pace = accountPacer(provider, credentialId)
  const listing = (async () => {
    await pace?.(requestSignal)
    return session.listTools(requestSignal, { requireComplete: true })
  })().then((tools) => {
    byName = new Map(
      tools.filter((tool) => allowed.includes(tool.name)).map((tool) => [tool.name, tool])
    )
  })
  if (callWhileListing) {
    // Every call awaits the listing and reports its failure; a client closed first never does.
    listing.catch(() => {})
  } else {
    await listing.catch(async (error: unknown) => {
      await session.disconnect()
      throw error
    })
  }
  const requireCompatible = (name: string, args: Record<string, unknown>) => {
    const tool = byName?.get(name)
    if (!tool)
      throw new NativeSearchError(
        'unavailable',
        `${label} no longer advertises ${name}. Reconnect or update the connector.`,
        undefined,
        undefined,
        'mcp_tool_unavailable'
      )
    if (!compileMcpToolSchema(tool.inputSchema)(args))
      throw new NativeSearchError(
        'unavailable',
        `${label} rejected these search arguments. Its current tool schema is incompatible with this query.`,
        undefined,
        undefined,
        'mcp_schema_incompatible'
      )
  }
  let checking: ReturnType<typeof loadCurrent> | undefined
  const check = () => {
    const current = loadCurrent()
    checking = current
    const settle = () => {
      if (checking === current) checking = undefined
    }
    current.then(settle, settle)
    return current
  }
  /**
   * A call about to be sent joins a check already in flight, so concurrent calls share one
   * connection lookup; a call with none in flight checks afresh. Every answer gets its own check.
   */
  const checkBeforeSend = () => checking ?? check()
  const send = async (
    name: string,
    args: Record<string, unknown>,
    record: (outcome: { pacedMs: number }) => void
  ) => {
    if (pace) {
      const waitStarted = performance.now()
      try {
        await pace(requestSignal)
      } finally {
        record({ pacedMs: Math.round(performance.now() - waitStarted) })
      }
    }
    // The grant is checked after any wait for a slot, so a revocation meanwhile is still caught.
    await checkBeforeSend()
    return session.callTool({ name, arguments: args }, { signal: requestSignal, timeoutMs: 10_000 })
  }
  const budget = 12 * Math.min(4, Math.max(1, searches))
  let requests = 0
  return {
    serverUrl: initial.mcpServerUrl,
    close: () => {
      closed.abort()
      return session.disconnect()
    },
    listed: () => listing,
    remaining: () => Math.max(0, budget - requests),
    hasTool: (name) => byName?.has(name) ?? false,
    hasArgument(name, path) {
      let schema: Record<string, unknown> = toRecord(byName?.get(name)?.inputSchema)
      for (const key of path.split('.')) {
        const property = toRecord(schema.properties)[key]
        if (!isRecordLike(property)) return false
        schema = property
      }
      return true
    },
    async call(name, args) {
      return withSearchRequestDiagnostics(
        { transport: 'mcp', tool: allowed.includes(name) ? name : undefined },
        async (record) => {
          signal.throwIfAborted()
          if (!allowed.includes(name))
            throw new NativeSearchError('unavailable', `${label} Search permits read-only tools.`)
          if (++requests > budget)
            throw new NativeSearchError(
              'unavailable',
              `${label} read request limit reached. Narrow the query.`,
              undefined,
              undefined,
              'request_budget_exceeded'
            )
          const known = byName !== undefined
          if (known) requireCompatible(name, args)
          const sent = send(name, args, record)
          if (!known) {
            // The listing decides first, so its failure wins and the early answer is dropped.
            sent.catch(() => {})
            await listing
            requireCompatible(name, args)
          }
          const result = await sent
          await check()
          try {
            return managedMcpPayload(result, label)
          } catch (error) {
            // The provider did no work for a refused request, so its retry isn't charged twice.
            if (error instanceof NativeSearchError && error.status === 'rate_limited') requests--
            throw error
          }
        }
      )
    },
  }
}
