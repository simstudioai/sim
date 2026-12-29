import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import { sha256Hex } from '@sim/security/hash'
import { getDomain } from 'tldts'

/** What the authorization server sent back to Sim's callback. */
export interface McpAuthorizationResponse {
  code: string
  state: string
  /** Who issued the code (RFC 9207). Absent from servers that do not send it. */
  iss?: string
}

/** A sign-in stopped because its code could reach a server other than the one that issued it. */
export class McpOauthSignInRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'McpOauthSignInRefusedError'
  }
}

interface SignInServer {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  /** Where the metadata was read from. */
  source: string
  sendsIssuer: boolean
}

function siteOf(url: string): string {
  const { hostname } = new URL(url)
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname
}

/** Mirrors the SDK, which falls back to fixed paths when the server publishes no metadata. */
function toSignInServer(discovery: OAuthDiscoveryState): SignInServer {
  const source = String(discovery.authorizationServerUrl)
  const metadata = discovery.authorizationServerMetadata
  return {
    issuer: metadata?.issuer ?? source,
    authorizationEndpoint:
      metadata?.authorization_endpoint ?? new URL('/authorize', source).toString(),
    tokenEndpoint: metadata?.token_endpoint ?? new URL('/token', source).toString(),
    source,
    sendsIssuer:
      metadata !== undefined &&
      'authorization_response_iss_parameter_supported' in metadata &&
      metadata.authorization_response_iss_parameter_supported === true,
  }
}

function withoutTrailingSlash(url: string): string {
  return url.replace(/\/$/, '')
}

/**
 * Keeps an authorization code with the server that issued it. The MCP server chooses the metadata,
 * so it can pair another provider's sign-in page with its own token endpoint (an OAuth mix-up).
 *
 * The metadata is read again for the code exchange, so what was checked at the start is bound into
 * `state`. Callers find the pending sign-in by its exact `state`, which makes the binding
 * tamper-proof without storing it separately.
 *
 * A sign-in page on the server's own site can still forward a person to another provider. Only that
 * provider sending `iss` reveals it.
 */
export class McpSignInBinding {
  private server?: SignInServer
  private response?: McpAuthorizationResponse

  constructor(private readonly mcpServerUrl: string) {}

  /** Records discovery, and refuses before the exchange when a response is waiting for it. */
  discovered(discovery: OAuthDiscoveryState): void {
    this.server = toSignInServer(discovery)
    if (this.response) this.assertResponse(this.server, this.response)
  }

  expectResponse(response: McpAuthorizationResponse): void {
    this.response = response
  }

  /** The `state` to send, carrying what the code exchange must still find. */
  bind(nonce: string): string {
    if (!this.server) throw new Error('MCP OAuth discovery did not run before authorization')
    this.assertTrusted(this.server)
    return `${nonce}.${this.fingerprint(this.server)}`
  }

  private fingerprint({ issuer, tokenEndpoint }: SignInServer): string {
    return sha256Hex(JSON.stringify([issuer, tokenEndpoint]))
  }

  private assertTrusted(server: SignInServer): void {
    const { issuer, authorizationEndpoint, tokenEndpoint, source } = server
    const signInSite = siteOf(authorizationEndpoint)
    if (![tokenEndpoint, source, this.mcpServerUrl].some((url) => siteOf(url) === signInSite)) {
      throw new McpOauthSignInRefusedError(
        "This server's sign-in page and token address belong to different sites, so Sim can't sign in safely."
      )
    }
    if (
      withoutTrailingSlash(issuer) !== withoutTrailingSlash(source) &&
      siteOf(issuer) !== siteOf(tokenEndpoint)
    ) {
      throw new McpOauthSignInRefusedError(
        "This server names a sign-in service it doesn't belong to, so Sim can't sign in safely."
      )
    }
  }

  private assertResponse(server: SignInServer, { state, iss }: McpAuthorizationResponse): void {
    this.assertTrusted(server)
    if (state.split('.').at(-1) !== this.fingerprint(server)) {
      throw new McpOauthSignInRefusedError(
        "The server's sign-in settings changed. Start again to connect."
      )
    }
    if (iss === undefined ? server.sendsIssuer : iss !== server.issuer) {
      throw new McpOauthSignInRefusedError(
        "The sign-in came back from a different service than this server's, so Sim stopped it."
      )
    }
  }
}
