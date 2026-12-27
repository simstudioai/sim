import {
  discoverAuthorizationServerMetadata,
  discoverOAuthServerInfo,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { db } from '@sim/db'
import { mcpServers } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toStringOrNull } from '@sim/utils/coerce'
import { toError } from '@sim/utils/errors'
import { and, eq } from 'drizzle-orm'
import { decryptSecret } from '@/lib/core/security/encryption'
import { loadOauthRow } from '@/lib/mcp/oauth/storage'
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
    const revocationEndpoint = revocationEndpointOf(info.authorizationServerMetadata)
    if (!revocationEndpoint) return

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

    await postTokens(revocationEndpoint, row.tokens, clientId, clientSecret, ssrfGuardedFetch)
  } catch (error) {
    logger.warn(`Token revocation failed for server ${mcpServerId}`, {
      error: toError(error).message,
    })
  }
}

/**
 * Best-effort revocation of one person's tokens for a custom source. Only the sign-in service an
 * admin confirmed is contacted, never the MCP server. Never throws.
 */
export async function revokeCustomMcpTokens({
  serverUrl,
  authorizationServer,
  tokens,
  clientId,
  clientSecret,
}: {
  serverUrl: string
  authorizationServer: string
  tokens: OAuthTokens
  clientId: string
  clientSecret?: string
}): Promise<void> {
  try {
    if (!tokens.issuer || !isSameAuthorizationServer(tokens.issuer, authorizationServer)) return
    const fetchFn = createSsrfGuardedMcpFetch({ serverUrl, timeoutMs: REVOKE_TIMEOUT_MS })
    const metadata = await discoverAuthorizationServerMetadata(authorizationServer, { fetchFn })
    const endpoint = revocationEndpointOf(metadata)
    const secretInBody = takesSecretInBodyOnly(metadata)
    if (endpoint) await postTokens(endpoint, tokens, clientId, clientSecret, fetchFn, secretInBody)
  } catch (error) {
    logger.warn('Custom MCP token revocation failed', { error: toError(error).message })
  }
}

/** The SDK's OpenID metadata type leaves out `revocation_endpoint`, which servers still publish. */
function revocationEndpointOf(metadata: object | undefined): string | undefined {
  return metadata && 'revocation_endpoint' in metadata
    ? (toStringOrNull(metadata.revocation_endpoint) ?? undefined)
    : undefined
}

/** A server that lists its methods without Basic; one that lists none takes Basic (RFC 8414). */
function takesSecretInBodyOnly(metadata: object | undefined): boolean {
  if (!metadata) return false
  const listed =
    'revocation_endpoint_auth_methods_supported' in metadata
      ? metadata.revocation_endpoint_auth_methods_supported
      : 'token_endpoint_auth_methods_supported' in metadata
        ? metadata.token_endpoint_auth_methods_supported
        : undefined
  return (
    Array.isArray(listed) &&
    listed.includes('client_secret_post') &&
    !listed.includes('client_secret_basic')
  )
}

async function postTokens(
  endpoint: string,
  tokens: OAuthTokens,
  clientId: string,
  clientSecret: string | undefined,
  fetchFn: FetchLike,
  secretInBody = false
): Promise<void> {
  if (tokens.refresh_token)
    await postRevoke(
      endpoint,
      tokens.refresh_token,
      'refresh_token',
      clientId,
      clientSecret,
      fetchFn,
      secretInBody
    )
  if (tokens.access_token)
    await postRevoke(
      endpoint,
      tokens.access_token,
      'access_token',
      clientId,
      clientSecret,
      fetchFn,
      secretInBody
    )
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
  fetchFn: FetchLike,
  secretInBody: boolean
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REVOKE_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    }
    const params = new URLSearchParams({ token, token_type_hint: hint })
    if (clientSecret && !secretInBody) {
      headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`
    } else {
      params.set('client_id', clientId)
      if (clientSecret) params.set('client_secret', clientSecret)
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
