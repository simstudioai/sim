import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { generateId } from '@sim/utils/id'
import {
  getMcpOauthClientMetadataUrl,
  getMcpOauthRedirectUrl,
} from '@/lib/mcp/oauth/client-metadata'
import { assertPinnedOauthOrigin, pinnedClientAuthentication } from '@/lib/mcp/oauth/origin-pin'
import {
  McpOauthRedirectRequired,
  type PreregisteredClient,
  withPinnedIssuer,
} from '@/lib/mcp/oauth/provider'
import { clearClient, type McpOauthRow, saveClientInformation } from '@/lib/mcp/oauth/storage'

interface ManagedMcpOauthProviderInit {
  clientRow: McpOauthRow
  /** The MCP server being authorized; decides whether Sim offers its metadata document. */
  serverUrl: string
  preregistered?: PreregisteredClient
  tokens?: OAuthTokens
  codeVerifier?: string
  onSaveTokens: (tokens: OAuthTokens | null) => Promise<void>
}

/** Shares server client registration while keeping grant tokens scoped to one enrollment. */
export class ManagedMcpOauthProvider implements OAuthClientProvider {
  private readonly clientRow: McpOauthRow
  private readonly serverUrl: string
  private readonly preregistered?: PreregisteredClient
  private readonly onSaveTokens: (tokens: OAuthTokens | null) => Promise<void>
  private currentTokens?: OAuthTokens
  private currentState?: string
  private currentCodeVerifier?: string
  /** Defined only for a pinned registration, so every other client keeps the SDK's own handling. */
  addClientAuthentication?: OAuthClientProvider['addClientAuthentication']

  constructor({
    clientRow,
    serverUrl,
    preregistered,
    tokens,
    codeVerifier,
    onSaveTokens,
  }: ManagedMcpOauthProviderInit) {
    this.clientRow = clientRow
    this.serverUrl = serverUrl
    this.preregistered = preregistered
    this.currentTokens = tokens
    this.currentCodeVerifier = codeVerifier
    this.onSaveTokens = onSaveTokens
    const origin = preregistered?.authorizationOrigin
    if (preregistered && origin) {
      this.addClientAuthentication = pinnedClientAuthentication({
        ...preregistered,
        authorizationOrigin: origin,
      })
    }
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
    await this.onSaveTokens(tokens)
    this.currentTokens = tokens
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    if (this.preregistered?.authorizationOrigin) {
      assertPinnedOauthOrigin(
        authorizationUrl,
        this.preregistered.authorizationOrigin,
        'authorization endpoint'
      )
    }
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
