import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { OAUTH_ERRORS } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { isPlainRecord } from '@sim/utils/object'

/** A pinned registration was about to present its credentials or its user to another origin. */
export class McpOauthOriginPinError extends Error {
  constructor(step: string) {
    super(`MCP OAuth ${step} is outside the origin this registration is pinned to`)
    this.name = 'McpOauthOriginPinError'
  }
}

export function assertPinnedOauthOrigin(url: string | URL, origin: string, step: string): void {
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.origin !== origin) {
    throw new McpOauthOriginPinError(step)
  }
}

interface PinnedClient {
  clientId: string
  clientSecret?: string
  tokenEndpointAuthMethod?: 'client_secret_basic' | 'client_secret_post'
  authorizationOrigin: string
}

/**
 * The SDK calls this for every token request with the endpoint it is about to post to, on every
 * path that reaches the provider. Refusing here keeps the client secret, the authorization code
 * and the refresh token off any other origin, whatever the server's metadata names.
 */
export function pinnedClientAuthentication(
  client: PinnedClient
): NonNullable<OAuthClientProvider['addClientAuthentication']> {
  return (headers, params, url) => {
    assertPinnedOauthOrigin(url, client.authorizationOrigin, 'token endpoint')
    if (client.clientSecret && client.tokenEndpointAuthMethod === 'client_secret_basic') {
      headers.set(
        'Authorization',
        `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`
      )
      return
    }
    params.set('client_id', client.clientId)
    if (client.clientSecret) params.set('client_secret', client.clientSecret)
  }
}

/** The token endpoint answered with a server error. Retry later; nothing about the grant changed. */
export class McpOauthTokenEndpointUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`MCP OAuth token endpoint answered ${status}`)
    this.name = 'McpOauthTokenEndpointUnavailableError'
  }
}

/** The response's OAuth error code, or `server_error` for anything that does not carry a known one. */
async function oauthErrorCode(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (
      isPlainRecord(body) &&
      typeof body.error === 'string' &&
      Object.hasOwn(OAUTH_ERRORS, body.error)
    )
      return body.error
  } catch {
    // An unreadable body has no code to keep.
  }
  return 'server_error'
}

/**
 * Wraps the fetch a pinned registration's token requests go through. Every other request passes
 * untouched: the SDK sends only token requests as a form.
 *
 * A 5xx is an outage whatever its body says. The SDK picks its error class from the body alone, so
 * a 503 carrying `invalid_grant` would otherwise discard a working grant.
 *
 * A refusal is reduced to its error code. The SDK puts the rest of the body in the error's message,
 * which callers log, and a server can echo the client secret, the code or the refresh token in it.
 */
export function guardPinnedTokenResponses(fetchFn: FetchLike): FetchLike {
  return async (url, init) => {
    const response = await fetchFn(url, init)
    if (!(init?.body instanceof URLSearchParams) || response.ok) return response
    if (response.status >= 500) {
      await response.body?.cancel()
      throw new McpOauthTokenEndpointUnavailableError(response.status)
    }
    return Response.json({ error: await oauthErrorCode(response) }, { status: 400 })
  }
}
