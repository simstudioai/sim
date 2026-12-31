import { type NextRequest, NextResponse } from 'next/server'
import { organizationKnowledgeMcpContract } from '@/lib/api/contracts/knowledge/mcp'
import { isAuthDisabled } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { searchMcpResourceMetadata } from '@/ee/sim-search/lib/mcp/oauth-metadata'
import { getSearchMcpUrl } from '@/ee/sim-search/lib/mcp/urls'

export const GET = withRouteHandler(
  async (_request: NextRequest, context: { params: Promise<{ organizationId: string }> }) => {
    if (isAuthDisabled) return new NextResponse(null, { status: 404 })
    const parsed = organizationKnowledgeMcpContract.params.safeParse(await context.params)
    if (!parsed.success) return new NextResponse(null, { status: 404 })
    return searchMcpResourceMetadata(getSearchMcpUrl(parsed.data.organizationId))
  }
)
