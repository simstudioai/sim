import { NextResponse } from 'next/server'
import { getMcpOauthClientMetadataDocumentContract } from '@/lib/api/contracts/mcp'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { buildMcpOauthClientMetadataDocument } from '@/lib/mcp/oauth/client-metadata'

export const dynamic = 'force-dynamic'

/** The document changes only with the deployment's configuration. */
const CLIENT_METADATA_CACHE_SECONDS = 3600

const documentSchema = getMcpOauthClientMetadataDocumentContract.response.schema

/**
 * Sim's public OAuth Client ID Metadata Document, fetched by MCP authorization servers Sim presents
 * this URL to as its `client_id`. Served even while the setting is off: authorization servers fetch
 * it again on refresh, so grants already issued would otherwise be stranded.
 */
export const GET = withRouteHandler(() =>
  NextResponse.json(documentSchema.parse(buildMcpOauthClientMetadataDocument()), {
    headers: { 'Cache-Control': `public, max-age=${CLIENT_METADATA_CACHE_SECONDS}` },
  })
)
