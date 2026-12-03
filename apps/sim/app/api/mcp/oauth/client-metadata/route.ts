import { NextResponse } from 'next/server'
import { getMcpOauthClientMetadataDocumentContract } from '@/lib/api/contracts/mcp'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { buildMcpOauthClientMetadataDocument } from '@/lib/mcp/oauth/client-metadata'

export const dynamic = 'force-dynamic'

/** The document changes only with the deployment's configuration. */
const CLIENT_METADATA_CACHE_SECONDS = 3600

const documentSchema = getMcpOauthClientMetadataDocumentContract.response.schema

/**
 * Sim's OAuth Client ID Metadata Document, fetched by MCP authorization servers that Sim presents
 * this URL to as its `client_id`. It is public by design and served even while the deployment does
 * not present it: turning the setting off must not strand grants already issued to this client,
 * whose authorization servers fetch the document again when they refresh. The contract's strict
 * schema checks it on the way out, so the document never carries a field the contract lacks.
 */
export const GET = withRouteHandler(() =>
  NextResponse.json(documentSchema.parse(buildMcpOauthClientMetadataDocument()), {
    headers: { 'Cache-Control': `public, max-age=${CLIENT_METADATA_CACHE_SECONDS}` },
  })
)
