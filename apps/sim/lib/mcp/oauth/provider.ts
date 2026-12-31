import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import { db } from '@sim/db'
import { mcpServers } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { decryptSecret } from '@/lib/core/security/encryption'
import {
  GLEAN_SIGN_IN_SCOPES,
  MANAGED_MCP_CONNECTORS,
  requireManagedMcpConnectorUrl,
} from '@/lib/credential-groups/managed-mcp-connectors'
import { isSearchProviderEnabled } from '@/lib/knowledge/live/provider-rollout'
import { getMcpOauthClientMetadataUrl } from '@/lib/mcp/oauth/client-metadata'
import {
  assertPinnedOauthOrigin,
  type PinnableOauthProvider,
  pinnedClientAuthentication,
} from '@/lib/mcp/oauth/origin-pin'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { getSharedHubSpotMcpClient, getSharedZoomMcpClient } from '@/lib/mcp/oauth/shared-clients'
import { type McpAuthorizationResponse, McpSignInBinding } from '@/lib/mcp/oauth/sign-in-binding'
import {
  clearClient,
  clearState,
  clearTokens,
  clearVerifier,
  type McpOauthRow,
  saveClientInformation as saveClientInformationDb,
  saveCodeVerifier as saveCodeVerifierDb,
  saveState,
  saveTokens as saveTokensDb,
} from '@/lib/mcp/oauth/storage'
import { createEnvVarPattern } from '@/executor/utils/reference-validation'

const logger = createLogger('SimMcpOauthProvider')

export class McpOauthRedirectRequired extends Error {
  constructor(public readonly authorizationUrl: string) {
    super('MCP OAuth redirect required')
    this.name = 'McpOauthRedirectRequired'
  }
}

export interface PreregisteredClient {
  clientId: string
  clientSecret?: string
  configurationFingerprint?: string
  scope?: string
  tokenEndpointAuthMethod?: 'client_secret_basic' | 'client_secret_post'
  /**
   * Authorization server the credentials are registered with. When unset, they are bound to
   * the issuer of the current grant, so the SDK never presents the secret to another server.
   */
  issuer?: string
  /**
   * The only origin the token and authorization endpoints may be on. Set for a registration
   * whose authorization server is known to share its MCP server's host. It also reduces a token
   * refusal to its error code and treats a 5xx as an outage. For a person's own grant, kept by
   * `ManagedMcpOauthProvider`, the recorded scopes stay when a response omits them, and the grant
   * stays when the server refuses the client.
   */
  authorizationOrigin?: string
}

/**
 * Grants saved before the SDK stamped `issuer` are otherwise refreshed against whichever
 * authorization server the MCP server names. A pinned registration could only have obtained
 * them from its own server, so they are bound to it.
 */
export function withPinnedIssuer(
  tokens: OAuthTokens | undefined,
  preregistered: PreregisteredClient | undefined
): OAuthTokens | undefined {
  if (!tokens || tokens.issuer || !preregistered?.issuer) return tokens
  return { ...tokens, issuer: preregistered.issuer }
}

interface SimMcpOauthProviderInit {
  row: McpOauthRow
  /** The MCP server being authorized; decides whether Sim offers its metadata document. */
  serverUrl: string
  scope?: string
  /**
   * Optional user-supplied client credentials. When provided, the SDK skips
   * Dynamic Client Registration and uses these for the auth/token exchange.
   */
  preregistered?: PreregisteredClient
  /**
   * The grant belongs to every member and this caller did not ask to reauthorize it: a
   * refreshed token still persists, but clearing the grant, registering a client or starting
   * an authorization flow fails with {@link McpOauthGrantPreservedError} before any write.
   */
  preserveGrant?: boolean
}

/** A refresh failed where reauthorizing the shared grant is left to an explicit reconnect. */
class McpOauthGrantPreservedError extends Error {
  constructor(step: string) {
    super(`MCP OAuth grant left unchanged: ${step} requires an explicit reconnect`)
    this.name = 'McpOauthGrantPreservedError'
  }
}

export class SimMcpOauthProvider implements PinnableOauthProvider {
  private row: McpOauthRow
  private readonly serverUrl: string
  private readonly scope?: string
  private readonly preregistered?: PreregisteredClient
  private readonly preserveGrant: boolean
  private readonly signIn: McpSignInBinding
  readonly isOriginPinned: boolean
  /** Defined only for a pinned registration, so every other client keeps the SDK's own handling. */
  addClientAuthentication?: OAuthClientProvider['addClientAuthentication']

  constructor({
    row,
    serverUrl,
    scope,
    preregistered,
    preserveGrant = false,
  }: SimMcpOauthProviderInit) {
    this.row = row
    this.serverUrl = serverUrl
    this.scope = preregistered?.scope ?? scope
    this.preregistered = preregistered
    this.preserveGrant = preserveGrant
    this.signIn = new McpSignInBinding(serverUrl)
    this.isOriginPinned = preregistered?.authorizationOrigin !== undefined
    this.addClientAuthentication = pinnedClientAuthentication(preregistered)
  }

  private assertMayChangeGrant(step: string): void {
    if (this.preserveGrant) throw new McpOauthGrantPreservedError(step)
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
   * Documents. The SDK prefers it to dynamic registration and never reaches it while a
   * pre-registered client or a stored registration is present.
   */
  get clientMetadataUrl(): string | undefined {
    return getMcpOauthClientMetadataUrl(this.serverUrl)
  }

  get clientMetadata(): OAuthClientMetadata {
    const meta: OAuthClientMetadata = {
      client_name: 'Sim',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method:
        this.preregistered?.tokenEndpointAuthMethod ??
        (this.preregistered?.clientSecret ? 'client_secret_post' : 'none'),
    }
    if (this.scope) meta.scope = this.scope
    return meta
  }

  saveDiscoveryState(discovery: OAuthDiscoveryState): void {
    this.signIn.discovered(discovery)
  }

  /** Must be called before exchanging the code this response carries. */
  expectAuthorizationResponse(response: McpAuthorizationResponse): void {
    this.signIn.expectResponse(response)
  }

  async state(): Promise<string> {
    this.assertMayChangeGrant('authorization')
    const state = this.signIn.bind(generateId())
    await saveState(this.row.id, state, 'provider.state')
    return state
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.preregistered) {
      return {
        client_id: this.preregistered.clientId,
        client_secret: this.preregistered.clientSecret,
        redirect_uris: [this.redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method:
          this.preregistered.tokenEndpointAuthMethod ??
          (this.preregistered.clientSecret ? 'client_secret_post' : 'none'),
        issuer: this.preregistered.issuer ?? this.row.tokens?.issuer,
      }
    }
    return this.row.clientInformation ?? undefined
  }

  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    if (this.preregistered) return
    this.assertMayChangeGrant('client registration')
    await saveClientInformationDb(this.row.id, info)
    this.row.clientInformation = info
  }

  tokens(): OAuthTokens | undefined {
    return withPinnedIssuer(this.signIn.usable(this.row.tokens ?? undefined), this.preregistered)
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const grant = this.signIn.stamp(tokens)
    await saveTokensDb(this.row.id, grant)
    this.row.tokens = grant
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
    this.assertMayChangeGrant('authorization')
    await saveCodeVerifierDb(this.row.id, codeVerifier)
    this.row.codeVerifier = codeVerifier
  }

  async codeVerifier(): Promise<string> {
    if (!this.row.codeVerifier) {
      throw new Error('No PKCE code verifier saved for this MCP OAuth session')
    }
    return this.row.codeVerifier
  }

  async invalidateCredentials(
    scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'
  ): Promise<void> {
    if (scope !== 'discovery') this.assertMayChangeGrant(`invalidating ${scope} credentials`)
    if (scope === 'all' || scope === 'client') {
      await clearClient(this.row.id)
      this.row.clientInformation = null
    }
    if (scope === 'all' || scope === 'tokens') {
      await clearTokens(this.row.id)
      this.row.tokens = null
    }
    if (scope === 'all' || scope === 'verifier') {
      await clearVerifier(this.row.id)
      await clearState(this.row.id, `invalidateCredentials:${scope}`)
      this.row.codeVerifier = null
    }
  }

  get rowId(): string {
    return this.row.id
  }
}

async function decryptClientSecret(serverId: string, encrypted: string): Promise<string> {
  try {
    return (await decryptSecret(encrypted)).decrypted
  } catch {
    logger.error('Failed to decrypt preregistered MCP OAuth client secret', { serverId })
    throw new Error('Failed to decrypt preregistered MCP OAuth client secret')
  }
}

/**
 * The OAuth client registered for a server, for use at `serverUrl`: the URL the caller read
 * earlier and is about to connect to. A server moved since then is refused, so a secret entered for
 * its new URL is never sent to the old one. A stored URL holding env references cannot be compared
 * with the resolved one a caller holds, so it is not checked.
 */
export async function loadPreregisteredClient(
  serverId: string,
  serverUrl: string
): Promise<PreregisteredClient | undefined> {
  const [row] = await db
    .select({
      clientId: mcpServers.oauthClientId,
      clientSecret: mcpServers.oauthClientSecret,
      connectorId: mcpServers.managedConnectorId,
      workspaceId: mcpServers.workspaceId,
      organizationId: mcpServers.organizationId,
      url: mcpServers.url,
      authType: mcpServers.authType,
      groupId: mcpServers.credentialGroupId,
      enabled: mcpServers.enabled,
      deletedAt: mcpServers.deletedAt,
    })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId))
    .limit(1)
  if (!row) return undefined
  if (row.url && row.url !== serverUrl && !createEnvVarPattern().test(row.url))
    throw new Error('The MCP server URL changed; reload and try again')
  if (row.connectorId === 'zoom') {
    if (
      row.url !== MANAGED_MCP_CONNECTORS.zoom.url ||
      row.authType !== 'oauth' ||
      !row.groupId ||
      !row.enabled ||
      row.deletedAt
    )
      return undefined
    if (!(await isSearchProviderEnabled('zoom', resourceScopeFromOwner(row))))
      throw new Error('Zoom Search is not available for this organization')
    if (row.clientId || row.clientSecret)
      throw new Error('Zoom Search uses the deployment OAuth registration')
    const shared = getSharedZoomMcpClient()
    if (!shared)
      throw new Error(
        'Zoom sign-in is not configured. Ask your Sim administrator to configure the Zoom MCP OAuth client.'
      )
    return shared
  }
  if (row.connectorId === 'hubspot') {
    if (
      row.url !== MANAGED_MCP_CONNECTORS.hubspot.url ||
      row.authType !== 'oauth' ||
      !row.groupId ||
      !row.enabled ||
      row.deletedAt
    )
      return undefined
    if (!row.clientId && !row.clientSecret) {
      const shared = getSharedHubSpotMcpClient()
      if (!shared)
        throw new Error(
          'HubSpot sign-in is not configured. Ask your Sim administrator to configure the HubSpot MCP OAuth client.'
        )
      return shared
    }
    if (!row.clientId || !row.clientSecret)
      throw new Error('HubSpot OAuth registration is incomplete')
  }
  if (row.connectorId === 'glean') {
    // Returning nothing would hand back an unpinned provider, so a Glean row never does.
    if (!row.url || row.authType !== 'oauth' || !row.groupId || !row.enabled || row.deletedAt)
      throw new Error('Glean OAuth registration is not available')
    if (!row.clientId || !row.clientSecret)
      throw new Error('Glean OAuth registration is incomplete')
    // Glean's authorization server shares the tenant's backend host. Its exact issuer string is
    // only known from discovery, so the registration is pinned by origin instead of by issuer.
    return {
      clientId: row.clientId,
      clientSecret: await decryptClientSecret(serverId, row.clientSecret),
      scope: GLEAN_SIGN_IN_SCOPES.join(' '),
      tokenEndpointAuthMethod: 'client_secret_post',
      authorizationOrigin: new URL(requireManagedMcpConnectorUrl('glean', row.url)).origin,
    }
  }
  const issuer =
    row.connectorId === 'hubspot' ? MANAGED_MCP_CONNECTORS.hubspot.authorizationServer : undefined
  if (!row.clientId) return undefined
  const clientSecret = row.clientSecret
    ? await decryptClientSecret(serverId, row.clientSecret)
    : undefined
  return { clientId: row.clientId, clientSecret, issuer }
}
