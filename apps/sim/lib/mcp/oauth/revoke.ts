import { discoverOAuthServerInfo } from '@modelcontextprotocol/sdk/client/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { db } from '@sim/db'
import { mcpServers } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { and, eq } from 'drizzle-orm'
import { decryptSecret } from '@/lib/core/security/encryption'
import { isSameSite } from '@/lib/mcp/oauth/sign-in-binding'
import { loadOauthRow } from '@/lib/mcp/oauth/storage'
import { isSafeOauthUrl } from '@/lib/mcp/oauth/url-validation'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'

const logger = createLogger('McpOauthRevoke')
const REVOKE_TIMEOUT_MS = 5000

/**
 * Best-effort RFC 7009 revocation of tokens at the authorization server.
 * Never throws — revocation is advisory and must not block disconnect/delete flows.
 * The workspace scope is mandatory so a caller cannot revoke a server it has not
 * already resolved inside its authorized workspace.
 */
export async function revokeMcpOauthTokens(
  mcpServerId: string,
  workspaceId: string
): Promise<void> {
  try {
    const [server] = await db
      .select({
        url: mcpServers.url,
        oauthClientId: mcpServers.oauthClientId,
        oauthClientSecret: mcpServers.oauthClientSecret,
      })
      .from(mcpServers)
      .where(and(eq(mcpServers.id, mcpServerId), eq(mcpServers.workspaceId, workspaceId)))
      .limit(1)
    if (!server?.url) return

    const row = await loadOauthRow({ mcpServerId })
    if (!row?.tokens) return

    const ssrfGuardedFetch = createSsrfGuardedMcpFetch({ serverUrl: server.url })
    const info = await discoverOAuthServerInfo(server.url, { fetchFn: ssrfGuardedFetch }).catch(
      () => undefined
    )
    if (
      !info ||
      !row.tokens.issuer ||
      !isSameAuthorizationServer(row.tokens.issuer, info.authorizationServerUrl)
    ) {
      return
    }
    const metadata = info.authorizationServerMetadata as
      (Record<string, unknown> & { revocation_endpoint?: string }) | undefined
    const revocationEndpoint = metadata?.revocation_endpoint
    if (!revocationEndpoint || !isSafeOauthUrl(new URL(revocationEndpoint))) return
    const { tokenEndpoint } = row.tokens
    if (tokenEndpoint && !isSameSite(revocationEndpoint, tokenEndpoint)) return

    const clientInfo = row.clientInformation
    const clientId = clientInfo?.client_id ?? server.oauthClientId ?? undefined
    if (!clientId) return

    let clientSecret = clientInfo?.client_secret
    if (!clientSecret && server.oauthClientSecret) {
      try {
        const { decrypted } = await decryptSecret(server.oauthClientSecret)
        clientSecret = decrypted
      } catch {
        clientSecret = undefined
      }
    }

    const tokensToRevoke: Array<{ token: string; hint: 'refresh_token' | 'access_token' }> = []
    if (row.tokens.refresh_token) {
      tokensToRevoke.push({ token: row.tokens.refresh_token, hint: 'refresh_token' })
    }
    if (row.tokens.access_token) {
      tokensToRevoke.push({ token: row.tokens.access_token, hint: 'access_token' })
    }

    for (const { token, hint } of tokensToRevoke) {
      await postRevoke(revocationEndpoint, token, hint, clientId, clientSecret, ssrfGuardedFetch)
    }
  } catch (error) {
    logger.warn(`Token revocation failed for server ${mcpServerId}`, {
      error: toError(error).message,
    })
  }
}

/**
 * Tokens are only posted, with the client secret, to the authorization server the SDK stamped
 * them for. Unstamped legacy tokens are never revoked: their issuer cannot be verified.
 */
function isSameAuthorizationServer(issuer: string, authorizationServerUrl: string): boolean {
  const normalize = (value: string) => {
    try {
      return new URL(value).href
    } catch {
      return value
    }
  }
  return normalize(issuer) === normalize(authorizationServerUrl)
}

async function postRevoke(
  endpoint: string,
  token: string,
  hint: 'refresh_token' | 'access_token',
  clientId: string,
  clientSecret: string | undefined,
  fetchFn: FetchLike
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REVOKE_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    }
    const params = new URLSearchParams({ token, token_type_hint: hint })
    if (clientSecret) {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`
    } else {
      params.set('client_id', clientId)
    }
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: params.toString(),
      signal: controller.signal,
    })
    if (!res.ok) {
      logger.info(`Revocation returned ${res.status} for ${hint}; treating as best-effort`)
    }
  } finally {
    clearTimeout(timer)
  }
}
