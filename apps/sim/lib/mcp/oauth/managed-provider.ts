import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { generateId } from '@sim/utils/id'
import { getMcpOauthClientMetadataUrl } from '@/lib/mcp/oauth/client-metadata'
import {
  assertPinnedOauthOrigin,
  type PinnableOauthProvider,
  pinnedClientAuthentication,
} from '@/lib/mcp/oauth/origin-pin'
import {
  McpOauthRedirectRequired,
  type PreregisteredClient,
  withPinnedIssuer,
} from '@/lib/mcp/oauth/provider'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { clearClient, type McpOauthRow, saveClientInformation } from '@/lib/mcp/oauth/storage'

interface ManagedMcpOauthProviderInit {
  clientRow: McpOauthRow
  /** The MCP server being authorized; decides whether Sim offers its metadata document. */
  serverUrl: string
  preregistered?: PreregisteredClient
  /**
   * The only sign-in service this server may use, whatever service it names now. Registration, the
   * authorization redirect, the code exchange and refreshes all go to the one named here.
   */
  authorizationServer?: string
  tokens?: OAuthTokens
  codeVerifier?: string
  onSaveTokens: (tokens: OAuthTokens | null) => Promise<void>
}

/** Shares server client registration while keeping grant tokens scoped to one enrollment. */
export class ManagedMcpOauthProvider implements PinnableOauthProvider {
  private readonly clientRow: McpOauthRow
  private readonly serverUrl: string
  private readonly preregistered?: PreregisteredClient
  private readonly authorizationServer?: string
  private readonly onSaveTokens: (tokens: OAuthTokens | null) => Promise<void>
  private currentTokens?: OAuthTokens
  private currentState?: string
  private currentCodeVerifier?: string
  readonly isOriginPinned: boolean
  /** Defined only for a pinned registration, so every other client keeps the SDK's own handling. */
  addClientAuthentication?: OAuthClientProvider['addClientAuthentication']

  constructor({
    clientRow,
    serverUrl,
    preregistered,
    authorizationServer,
    tokens,
    codeVerifier,
    onSaveTokens,
  }: ManagedMcpOauthProviderInit) {
    this.clientRow = clientRow
    this.serverUrl = serverUrl
    this.preregistered = preregistered
    this.authorizationServer = authorizationServer
    this.currentTokens = tokens
    this.currentCodeVerifier = codeVerifier
    this.onSaveTokens = onSaveTokens
    this.isOriginPinned =
      authorizationServer !== undefined || preregistered?.authorizationOrigin !== undefined
    this.addClientAuthentication = pinnedClientAuthentication(preregistered)
  }

  /** Deployment registrations may restrict consent even when discovery advertises more tools. */
  get authorizationScope(): string | undefined {
    return this.preregistered?.scope
  }

  get redirectUrl(): string {
    return getMcpOauthRedirectUrl()
  }

  /**
   * Offered as the `client_id` when the authorization server accepts Client ID Metadata
   * Documents; the SDK then stores that URL as the shared client registration.
   */
  get clientMetadataUrl(): string | undefined {
    return getMcpOauthClientMetadataUrl(this.serverUrl)
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Sim',
      ...(this.preregistered?.scope ? { scope: this.preregistered.scope } : {}),
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method:
        this.preregistered?.tokenEndpointAuthMethod ??
        (this.preregistered?.clientSecret ? 'client_secret_post' : 'none'),
    }
  }

  async state(): Promise<string> {
    this.currentState = `mcp_cg_${generateId()}`
    return this.currentState
  }

  /** The SDK asks the MCP server for its sign-in service only when this names none. */
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.authorizationServer
      ? { authorizationServerUrl: this.authorizationServer }
      : undefined
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    if (!this.preregistered) return this.clientRow.clientInformation ?? undefined
    return {
      client_id: this.preregistered.clientId,
      client_secret: this.preregistered.clientSecret,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method:
        this.preregistered.tokenEndpointAuthMethod ??
        (this.preregistered.clientSecret ? 'client_secret_post' : 'none'),
      issuer: this.preregistered.issuer ?? this.currentTokens?.issuer,
    }
  }

  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    if (this.preregistered) return
    await saveClientInformation(this.clientRow.id, info)
    this.clientRow.clientInformation = info
  }

  tokens(): OAuthTokens | undefined {
    return withPinnedIssuer(this.currentTokens, this.preregistered)
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    // A token response may leave `scope` out to mean what was asked for, or on a refresh what
    // was held. A pinned registration's grant is read for its scopes, so the record is kept.
    const scope = this.currentTokens?.scope ?? this.preregistered?.scope
    const saved = this.isOriginPinned && !tokens.scope && scope ? { ...tokens, scope } : tokens
    await this.onSaveTokens(saved)
    this.currentTokens = saved
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    assertPinnedOauthOrigin(
      authorizationUrl,
      this.preregistered?.authorizationOrigin,
      'authorization endpoint'
    )
    throw new McpOauthRedirectRequired(authorizationUrl.toString())
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    this.currentCodeVerifier = codeVerifier
  }

  async codeVerifier(): Promise<string> {
    if (!this.currentCodeVerifier) {
      throw new Error('No PKCE code verifier saved for this managed MCP OAuth session')
    }
    return this.currentCodeVerifier
  }

  async invalidateCredentials(
    scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'
  ): Promise<void> {
    // The SDK asks for 'all' when the server refuses the client itself. A pinned client is the
    // organization's static registration, which discarding a person's grant cannot repair.
    if (scope === 'all' && this.isOriginPinned && this.preregistered) return
    if (scope === 'all' || scope === 'client') {
      await clearClient(this.clientRow.id)
      this.clientRow.clientInformation = null
    }
    if (scope === 'all' || scope === 'tokens') {
      await this.onSaveTokens(null)
      this.currentTokens = undefined
    }
    if (scope === 'all' || scope === 'verifier') {
      this.currentState = undefined
      this.currentCodeVerifier = undefined
    }
  }

  requireAuthorizationAttempt(): { state: string; codeVerifier: string } {
    if (!this.currentState || !this.currentCodeVerifier) {
      throw new Error('Managed MCP OAuth provider did not produce state and PKCE verifier')
    }
    return { state: this.currentState, codeVerifier: this.currentCodeVerifier }
  }
}
