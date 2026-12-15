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

/** Throws when the registration is pinned to an origin and `url` is not on it over https. */
export function assertPinnedOauthOrigin(
  url: string | URL,
  origin: string | undefined,
  step: string
): void {
  if (!origin) return
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.origin !== origin) {
    throw new McpOauthOriginPinError(step)
  }
}

interface PinnedClient {
  clientId: string
  clientSecret?: string
  tokenEndpointAuthMethod?: 'client_secret_basic' | 'client_secret_post'
  authorizationOrigin?: string
}

/**
 * The SDK calls this for every token request with the endpoint it is about to post to, on every
 * path that reaches the provider. Refusing here keeps the client secret, the authorization code
 * and the refresh token off any other origin, whatever the server's metadata names. Undefined for a
 * registration with no pinned origin, which keeps the SDK's own handling.
 */
export function pinnedClientAuthentication(
  client: PinnedClient | undefined
): OAuthClientProvider['addClientAuthentication'] {
  if (!client?.authorizationOrigin) return undefined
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

/** The body's OAuth error code, or `server_error` for anything that does not carry a known one. */
function oauthErrorCode(body: unknown): string {
  return isPlainRecord(body) &&
    typeof body.error === 'string' &&
    Object.hasOwn(OAUTH_ERRORS, body.error)
    ? body.error
    : 'server_error'
}

/**
 * Wraps the fetch a provider's token requests go through, when its registration is pinned; only
 * those providers define `addClientAuthentication`. Every other request passes untouched: the SDK
 * sends only token requests as a form.
 *
 * A 5xx is an outage whatever its body says. The SDK picks its error class from the body alone, so
 * a 503 carrying `invalid_grant` would otherwise discard a working grant.
 *
 * Anything but a JSON success is reduced to its error code. The SDK quotes the body in its error's
 * message, which callers log, and a server can echo the client secret, the code or a token in it.
 */
export function guardPinnedTokenResponses(
  provider: OAuthClientProvider | undefined,
  fetchFn: FetchLike
): FetchLike {
  if (!provider?.addClientAuthentication) return fetchFn
  return async (url, init) => {
    const response = await fetchFn(url, init)
    if (!(init?.body instanceof URLSearchParams)) return response
    if (response.status >= 500) {
      await response.body?.cancel()
      throw new McpOauthTokenEndpointUnavailableError(response.status)
    }
    const body: unknown = await response.json().catch(() => undefined)
    if (response.ok && isPlainRecord(body)) return Response.json(body)
    return Response.json({ error: oauthErrorCode(body) }, { status: 400 })
  }
}
