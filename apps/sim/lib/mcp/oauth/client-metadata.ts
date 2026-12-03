import type { McpOauthClientMetadataDocument } from '@/lib/api/contracts/mcp'
import { isHosted, isMcpOauthClientMetadataDocumentEnabled } from '@/lib/core/config/env-flags'
import { getBaseUrl } from '@/lib/core/utils/urls'

const MCP_OAUTH_CALLBACK_PATH = '/api/mcp/oauth/callback'

/**
 * Where Sim serves its Client ID Metadata Document. The URL is Sim's `client_id` at every
 * authorization server that accepted it, so changing the path makes Sim a different client there
 * and strands the grants issued to the old one.
 */
const MCP_OAUTH_CLIENT_METADATA_PATH = '/api/mcp/oauth/client-metadata'

/** Square app icon, which consent screens show beside the client name. */
const MCP_OAUTH_CLIENT_LOGO_PATH = '/favicon/web-app-manifest-512x512.png'

/**
 * MCP servers that advertise Client ID Metadata Documents but reject Sim's: Canva fetches the
 * document, then refuses its redirect URI unless Canva has allowlisted it. They register
 * dynamically instead.
 */
const CLIENT_METADATA_DOCUMENT_EXCLUDED_HOSTS: ReadonlySet<string> = new Set(['mcp.canva.com'])

function hostOf(serverUrl: string): string {
  return URL.canParse(serverUrl) ? new URL(serverUrl).hostname : ''
}

/**
 * The redirect URI Sim sends in every MCP authorization request. Clients registered dynamically
 * recorded this exact string, and the metadata document lists it, so it must not change shape.
 */
export function getMcpOauthRedirectUrl(): string {
  return `${getBaseUrl()}${MCP_OAUTH_CALLBACK_PATH}`
}

/**
 * The metadata document's URL, in the normalized form the draft asks a client to use: the
 * authorization server compares it to the document's `client_id` character for character.
 */
function getMcpOauthClientMetadataDocumentUrl(): string {
  return new URL(`${getBaseUrl()}${MCP_OAUTH_CLIENT_METADATA_PATH}`).href
}

/**
 * The `client_id` Sim offers to authorization servers that accept Client ID Metadata Documents, or
 * undefined to register dynamically instead. A non-HTTPS URL is never offered: the MCP SDK rejects
 * one before it checks whether the server supports the documents, which would fail every OAuth
 * connection rather than only the ones that use them. Nor is it offered to an MCP server whose
 * authorization server advertises the documents but turns Sim away when presented with one.
 */
export function getMcpOauthClientMetadataUrl(serverUrl: string): string | undefined {
  if (!isMcpOauthClientMetadataDocumentEnabled) return undefined
  if (CLIENT_METADATA_DOCUMENT_EXCLUDED_HOSTS.has(hostOf(serverUrl))) return undefined
  const url = getMcpOauthClientMetadataDocumentUrl()
  return url.startsWith('https://') ? url : undefined
}

/**
 * Sim's Client ID Metadata Document. Every value comes from this deployment's configuration and
 * none from the request that fetches it, as the draft requires: a document shaped by its caller
 * would let anyone mint a client identity under Sim's URL. The terms and privacy links are Sim
 * Cloud's own, so a self-hosted deployment, whose operator sets its own terms, leaves them out.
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
