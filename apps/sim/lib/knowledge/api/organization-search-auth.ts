import type { NextRequest } from 'next/server'
import { authenticateV2Credential } from '@/lib/api/server/routes/v2-api-key-auth'
import { readV2CredentialHeaders } from '@/lib/api/server/routes/v2-credential-headers'
import { getSearchMcpUrl } from '@/lib/knowledge/mcp/urls'

const SEARCH_PATH = /^\/api\/v2\/organizations\/([^/]+)\/search$/

/**
 * The v2 credentials, with the OAuth tokens the organization's Search MCP server accepts: one bound to
 * that server, or an unbound Sim API grant such as the CLI's. A token bound to any other server is
 * refused, the Sim MCP server's included, so connecting an app there never gives it organization Search.
 */
export const organizationSearchAuth = {
  authenticate(request: NextRequest) {
    /** Kept as the caller encoded it: a malformed escape must fail to match, not to decode. */
    const encodedOrganizationId = SEARCH_PATH.exec(request.nextUrl.pathname)?.[1]
    if (!encodedOrganizationId)
      throw new Error('Organization Search authentication ran on another route')
    return authenticateV2Credential(readV2CredentialHeaders(request.headers), {
      resource: `${getSearchMcpUrl('')}${encodedOrganizationId}`,
      allowUnboundApiTokens: true,
    })
  },
} as const
