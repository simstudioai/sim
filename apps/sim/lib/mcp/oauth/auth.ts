import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { ManagedMcpOauthProvider } from '@/lib/mcp/oauth/managed-provider'
import { guardPinnedTokenResponses } from '@/lib/mcp/oauth/origin-pin'
import { SimMcpOauthProvider } from '@/lib/mcp/oauth/provider'
import type { McpAuthorizationResponse } from '@/lib/mcp/oauth/sign-in-binding'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'

type McpAuthOptions = Omit<Parameters<typeof auth>[1], 'authorizationCode'> & {
  /** Exchanges the code this carries, once it is shown to come from the server being signed in to. */
  authorizationResponse?: McpAuthorizationResponse
}

/**
 * Wraps the MCP SDK's `auth()` and defaults `fetchFn` to the SSRF-guarded
 * fetch. Every URL touched during an MCP OAuth exchange — discovery,
 * authorization, token, and revocation endpoints — can come from
 * attacker-controllable authorization-server metadata, so callers must not
 * be able to omit the guard by forgetting to pass `fetchFn` explicitly.
 * Pass `fetchFn` in `options` to override (e.g. in tests).
 */
export async function mcpAuthGuarded(
  provider: OAuthClientProvider,
  { authorizationResponse, ...options }: McpAuthOptions
): ReturnType<typeof auth> {
  const isSimProvider =
    provider instanceof ManagedMcpOauthProvider || provider instanceof SimMcpOauthProvider
  if (authorizationResponse) {
    if (!isSimProvider) throw new Error('This MCP OAuth provider cannot check who issued a code')
    provider.expectAuthorizationResponse(authorizationResponse)
  }
  const fetchFn =
    options.fetchFn ?? createSsrfGuardedMcpFetch({ serverUrl: String(options.serverUrl) })
  return auth(provider, {
    ...options,
    ...(isSimProvider && provider.authorizationScope ? { scope: provider.authorizationScope } : {}),
    ...(authorizationResponse ? { authorizationCode: authorizationResponse.code } : {}),
    fetchFn: guardPinnedTokenResponses(provider, fetchFn),
  })
}
