import type { NextRequest } from 'next/server'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { authenticateV2Credential } from '@/lib/api/server/routes/v2-api-key-auth'
import { readV2CredentialHeaders } from '@/lib/api/server/routes/v2-credential-headers'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

/**
 * The v2 credentials, with the OAuth tokens this organization's Search MCP server accepts. A token
 * bound to another server is refused, so an app connected to Sim MCP never gains organization Search.
 */
export const organizationSearchAuth = {
  authenticate(request: NextRequest, params: { organizationId?: string | string[] }) {
    /** An ID that is not one names no server, so no bound token matches and the contract refuses it. */
    const organizationId = organizationIdSchema.safeParse(params.organizationId).data ?? ''
    return authenticateV2Credential(
      readV2CredentialHeaders(request.headers),
      { resource: getSearchMcpUrl(organizationId), allowUnboundApiTokens: true },
      organizationId || undefined
    )
  },
} as const
