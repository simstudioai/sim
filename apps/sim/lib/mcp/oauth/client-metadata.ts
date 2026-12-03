import {
  getMcpOauthClientMetadataDocumentContract,
  type McpOauthClientMetadataDocument,
  mcpOauthCallbackContract,
} from '@/lib/api/contracts/mcp'
import { isHosted, isMcpOauthClientMetadataDocumentEnabled } from '@/lib/core/config/env-flags'
import { getBaseUrl } from '@/lib/core/utils/urls'

/** Square app icon, which consent screens show beside the client name. */
const MCP_OAUTH_CLIENT_LOGO_PATH = '/favicon/web-app-manifest-512x512.png'

/**
 * MCP servers that advertise Client ID Metadata Documents but reject Sim's: Canva fetches the
 * document, then refuses its redirect URI unless Canva has allowlisted it. They register
 * dynamically instead.
 */
const CLIENT_METADATA_DOCUMENT_EXCLUDED_HOSTS: ReadonlySet<string> = new Set(['mcp.canva.com'])

/**
 * The redirect URI Sim sends in every MCP authorization request. Clients registered dynamically
 * recorded this exact string, and the metadata document lists it, so it must not change shape.
 */
export function getMcpOauthRedirectUrl(): string {
  return `${getBaseUrl()}${mcpOauthCallbackContract.path}`
}

/**
 * The metadata document's URL, normalized because the authorization server compares it to the
 * document's `client_id` character for character. It is Sim's `client_id` at every server that
 * accepted it, so changing the route's path makes Sim a different client and strands its grants.
 */
function getMcpOauthClientMetadataDocumentUrl(): string {
  return new URL(`${getBaseUrl()}${getMcpOauthClientMetadataDocumentContract.path}`).href
}

/**
 * The `client_id` Sim offers to authorization servers that accept Client ID Metadata Documents, or
 * undefined to register dynamically instead. A non-HTTPS URL is never offered: the MCP SDK rejects
 * one before checking server support, which would fail every OAuth connection, not just these.
 */
export function getMcpOauthClientMetadataUrl(serverUrl: string): string | undefined {
  if (!isMcpOauthClientMetadataDocumentEnabled) return undefined
  const host = URL.canParse(serverUrl) ? new URL(serverUrl).hostname : ''
  if (CLIENT_METADATA_DOCUMENT_EXCLUDED_HOSTS.has(host)) return undefined
  const url = getMcpOauthClientMetadataDocumentUrl()
  return url.startsWith('https://') ? url : undefined
}

/**
 * Sim's Client ID Metadata Document. Every value comes from this deployment's configuration, never
 * from the fetching request, as the draft requires: a caller-shaped document would let anyone mint
 * a client identity under Sim's URL. Terms and privacy links are Sim Cloud's, so self-hosted
 * deployments omit them.
 */
export function buildMcpOauthClientMetadataDocument(): McpOauthClientMetadataDocument {
  return {
    client_id: getMcpOauthClientMetadataDocumentUrl(),
    client_name: 'Sim',
    client_uri: getBaseUrl(),
    logo_uri: `${getBaseUrl()}${MCP_OAUTH_CLIENT_LOGO_PATH}`,
    ...(isHosted
      ? { tos_uri: `${getBaseUrl()}/terms`, policy_uri: `${getBaseUrl()}/privacy` }
      : {}),
    redirect_uris: [getMcpOauthRedirectUrl()],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    token_endpoint_auth_methods_supported: ['none'],
  }
}
