import { createKnowledgeMcpHandlers } from '@/ee/sim-search/lib/mcp/route-handler'

export const dynamic = 'force-dynamic'

const handlers = createKnowledgeMcpHandlers()

export const POST = handlers.POST
export const GET = handlers.GET
export const DELETE = handlers.DELETE
