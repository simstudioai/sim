import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ManagedMcpToolSnapshot } from '@sim/db/schema'
import {
  loadCustomMcpRuntimeCredential,
  ManagedMcpCredentialError,
  saveManagedMcpToolSnapshot,
} from '@/lib/credentials/managed-mcp'
import type { CustomMcpCallBinding } from '@/lib/custom-mcp/call'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import { McpOauthRedirectRequired } from '@/lib/mcp/oauth/provider'
import { mcpService } from '@/lib/mcp/service'
import { toManagedMcpToolSnapshots } from '@/lib/mcp/tool-snapshot'
import type { McpToolCall, McpToolResult } from '@/lib/mcp/types'

interface CustomMcpConnectionInput {
  organizationId: string
  userId: string
  credentialId: string
  signal?: AbortSignal
  /** The error when the person signed in again after the connection opened. */
  signInChanged: () => Error
}

/**
 * The server turned the person's sign-in away and it could not be renewed, so it took nothing and
 * they have to reconnect.
 */
export function isSignInRefusal(error: unknown): boolean {
  return (
    (error instanceof ManagedMcpCredentialError && error.statusCode !== 500) ||
    error instanceof McpOauthRedirectRequired ||
    error instanceof UnauthorizedError ||
    (error instanceof StreamableHTTPError && error.code === 401)
  )
}

/**
 * A person's own connection to a custom source, opened on first use and held to the sign-in it
 * opened with. It checks nothing else: calls go through `runCustomMcpCall`.
 */
export function createCustomMcpConnection({
  organizationId,
  userId,
  credentialId,
  signal,
  signInChanged,
}: CustomMcpConnectionInput) {
  let opened: { grantedAt: Date; oauthConfigVersion: number } | undefined
  const requireSameSignIn = (
    current: Pick<CustomMcpCallBinding, 'grantedAt' | 'oauthConfigVersion'>
  ) => {
    if (
      opened?.grantedAt.toISOString() !== current.grantedAt ||
      opened.oauthConfigVersion !== current.oauthConfigVersion
    )
      throw signInChanged()
  }
  const load = async () => {
    const runtime = await loadCustomMcpRuntimeCredential({ organizationId, userId, credentialId })
    const { grantedAt, oauthConfigVersion } = runtime
    opened ??= { grantedAt, oauthConfigVersion }
    requireSameSignIn({ grantedAt: grantedAt.toISOString(), oauthConfigVersion })
    return runtime
  }
  const closed = new AbortController()
  const ended = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal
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
      ended
    )
  }
  let session: ReturnType<typeof open> | undefined
  const connected = () => (session ??= open())
  let listing: Promise<ManagedMcpToolSnapshot[]> | undefined
  /** The tools the server lists for this account now. */
  const tools = () =>
    (listing ??= connected()
      .then((client) => client.listTools(ended, { requireComplete: true }))
      .then(toManagedMcpToolSnapshots))
  return {
    closed: closed.signal,
    requireSameSignIn,
    tools,
    /** Lists the tools and keeps them, so settings and approvals show what the server has now. */
    async refreshTools() {
      const listed = await tools()
      if (!opened) throw signInChanged()
      await saveManagedMcpToolSnapshot(
        credentialId,
        listed,
        opened.oauthConfigVersion,
        opened.grantedAt
      )
      return listed
    },
    async call(
      call: McpToolCall,
      options: { signal?: AbortSignal; timeoutMs?: number }
    ): Promise<McpToolResult> {
      return (await connected()).callTool(call, options)
    },
    async close() {
      closed.abort()
      await (await session?.catch(() => undefined))?.disconnect()
    },
  }
}
