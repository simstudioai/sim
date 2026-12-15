import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'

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
