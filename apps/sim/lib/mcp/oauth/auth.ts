import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { ManagedMcpOauthProvider } from '@/lib/mcp/oauth/managed-provider'
import { guardPinnedTokenResponses } from '@/lib/mcp/oauth/origin-pin'
import { SimMcpOauthProvider } from '@/lib/mcp/oauth/provider'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'

type McpAuthOptions = Parameters<typeof auth>[1]

/** Whether the provider's registration may only authenticate at its own origin. */
export function isPinnedOauthProvider(provider: OAuthClientProvider): boolean {
  return (
    (provider instanceof ManagedMcpOauthProvider || provider instanceof SimMcpOauthProvider) &&
    provider.isPinnedToAuthorizationOrigin
  )
}

/**
 * Wraps the MCP SDK's `auth()` and defaults `fetchFn` to the SSRF-guarded
 * fetch. Every URL touched during an MCP OAuth exchange — discovery,
 * authorization, token, and revocation endpoints — can come from
 * attacker-controllable authorization-server metadata, so callers must not
 * be able to omit the guard by forgetting to pass `fetchFn` explicitly.
 * Pass `fetchFn` in `options` to override (e.g. in tests).
 */
export function mcpAuthGuarded(
  provider: OAuthClientProvider,
  options: McpAuthOptions
): ReturnType<typeof auth> {
  const fetchFn =
    options.fetchFn ?? createSsrfGuardedMcpFetch({ serverUrl: String(options.serverUrl) })
  return auth(provider, {
    ...options,
    ...((provider instanceof ManagedMcpOauthProvider || provider instanceof SimMcpOauthProvider) &&
    provider.authorizationScope
      ? { scope: provider.authorizationScope }
      : {}),
    fetchFn: isPinnedOauthProvider(provider) ? guardPinnedTokenResponses(fetchFn) : fetchFn,
  })
}
