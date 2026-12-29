import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { sha256Hex } from '@sim/security/hash'
import { parse } from 'tldts'
import { isSafeOauthUrl } from '@/lib/mcp/oauth/url-validation'

/** What the authorization server sent back to Sim's callback. */
export interface McpAuthorizationResponse {
  code: string
  state: string
  /** Who issued the code (RFC 9207). Absent from servers that do not send it. */
  iss?: string
}

/** A sign-in stopped because its code or tokens could reach a server they were not issued for. */
export class McpOauthSignInRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'McpOauthSignInRefusedError'
  }
}

/** Tokens with the endpoint that issued them. Grants saved before it was recorded have none. */
export interface McpOauthGrantTokens extends OAuthTokens {
  tokenEndpoint?: string
}

interface SignInServer {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  /** The authorization server URL the metadata was read for. */
  source: string
  sendsIssuer: boolean
  /** Whether the server names the resource its tokens are for, which the SDK then asks for. */
  namesResource: boolean
}

/** Providers whose own token endpoint is on a different site from their sign-in page. */
const SPLIT_PROVIDERS: Readonly<Record<string, string>> = {
  'https://accounts.google.com': 'https://oauth2.googleapis.com',
}

function siteOf(url: string): string {
  const { domain, hostname } = parse(url, { allowPrivateDomains: true })
  return domain ?? hostname ?? url
}

export function isSameSite(a: string, b: string): boolean {
  return siteOf(a) === siteOf(b)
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
    namesResource: discovery.resourceMetadata !== undefined,
  }
}

function withoutTrailingSlash(url: string): string {
  return url.replace(/\/$/, '')
}

function isSameUrl(a: string, b: string): boolean {
  return withoutTrailingSlash(a) === withoutTrailingSlash(b)
}

/**
 * Keeps an authorization code, and the refresh token it buys, with the server that issued it. The
 * MCP server chooses the metadata, so it can pair another provider's sign-in page with its own token
 * endpoint (an OAuth mix-up).
 *
 * The metadata is read again for the code exchange, so what was checked at the start is bound into
 * `state`. Callers find the pending sign-in by its exact `state`, which makes the binding
 * tamper-proof without storing it separately.
 *
 * Some cases depend on the other provider:
 * - A sign-in page on the server's own site can forward a person elsewhere, and a provider that
 *   hosts customers' servers on its own site looks like one of them. Only `iss` reveals either.
 * - A server can delegate to a provider openly and is then sent the access token, which is safe only
 *   if that provider limits the token to the requested resource.
 */
export class McpSignInBinding {
  private server?: SignInServer
  private response?: McpAuthorizationResponse

  constructor(private readonly mcpServerUrl: string) {}

  /** Records discovery, and refuses before any code or refresh token is sent when it is unsafe. */
  discovered(discovery: OAuthDiscoveryState): void {
    this.server = toSignInServer(discovery)
    const { authorizationEndpoint, tokenEndpoint } = this.server
    if (![authorizationEndpoint, tokenEndpoint].every((url) => isSafeOauthUrl(new URL(url)))) {
      throw new McpOauthSignInRefusedError(
        "This server's sign-in or token address doesn't use HTTPS, so Sim can't sign in safely."
      )
    }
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

  /** Records which endpoint issued `tokens`. */
  stamp(tokens: OAuthTokens): McpOauthGrantTokens {
    return this.server ? { ...tokens, tokenEndpoint: this.server.tokenEndpoint } : tokens
  }

  /** `tokens` without a refresh token that the discovered server did not issue. */
  usable(tokens: McpOauthGrantTokens | undefined): McpOauthGrantTokens | undefined {
    if (!tokens?.tokenEndpoint || !this.server) return tokens
    if (isSameSite(tokens.tokenEndpoint, this.server.tokenEndpoint)) return tokens
    return { ...tokens, refresh_token: undefined }
  }

  private fingerprint({ issuer, tokenEndpoint }: SignInServer): string {
    return sha256Hex(JSON.stringify([issuer, tokenEndpoint]))
  }

  private assertTrusted(server: SignInServer): void {
    const { authorizationEndpoint, tokenEndpoint, namesResource } = server
    const isKnownSplit =
      SPLIT_PROVIDERS[new URL(authorizationEndpoint).origin] === new URL(tokenEndpoint).origin
    if (
      !isKnownSplit &&
      !isSameSite(authorizationEndpoint, tokenEndpoint) &&
      !isSameSite(authorizationEndpoint, this.mcpServerUrl)
    ) {
      throw new McpOauthSignInRefusedError(
        "This server's sign-in page and token address belong to different sites, so Sim can't sign in safely."
      )
    }
    if (!namesResource && !isSameSite(tokenEndpoint, this.mcpServerUrl)) {
      throw new McpOauthSignInRefusedError(
        "This server uses another site's sign-in without saying what the access is for, so Sim can't sign in safely."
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
    if (iss === undefined ? server.sendsIssuer : !this.isIssuer(server, iss)) {
      throw new McpOauthSignInRefusedError(
        "The sign-in came back from a different service than this server's, so Sim stopped it."
      )
    }
  }

  /** The server chooses the issuer it claims, so the claim counts only for its own site's tokens. */
  private isIssuer({ issuer, source, tokenEndpoint }: SignInServer, iss: string): boolean {
    return (
      isSameUrl(iss, issuer) && (isSameUrl(issuer, source) || isSameSite(issuer, tokenEndpoint))
    )
  }
}
