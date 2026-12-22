import { createKnowledgeMcpHandlers } from '@/ee/sim-search/lib/mcp/route-handler'

export const dynamic = 'force-dynamic'
/** Above the five-minute limit of the `chat` tool, which answers with an error the caller can read. */
export const maxDuration = 360

const handlers = createKnowledgeMcpHandlers()

export const POST = handlers.POST
export const GET = handlers.GET
export const DELETE = handlers.DELETE
