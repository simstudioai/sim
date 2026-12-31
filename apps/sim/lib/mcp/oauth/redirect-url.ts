import { getBaseUrl } from '@/lib/core/utils/urls'

/** The path of the route where every MCP authorization server sends Sim its code. */
export const MCP_OAUTH_CALLBACK_PATH = '/api/mcp/oauth/callback'

/**
 * The redirect URI Sim sends in every MCP authorization request. Clients registered dynamically
 * recorded this exact string, and the metadata document lists it, so it must not change shape.
 */
export function getMcpOauthRedirectUrl(): string {
  return `${getBaseUrl()}${MCP_OAUTH_CALLBACK_PATH}`
}
