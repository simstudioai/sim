import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { listMyActivityMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  KNOWLEDGE_MCP_READ_ONLY,
  type KnowledgeMcpToolRunner,
  projectResult,
} from '@/lib/knowledge/mcp/tool-runner'
import { listMyActivity } from '@/lib/sim-search/live/activity'

interface ListMyActivityToolContext {
  execute: KnowledgeMcpToolRunner
  principal: Principal
  organizationId: string
  request: NextRequest
}

/**
 * Provider reads one call makes, for the rate limit: about one listing per connected source,
 * which is more than a single search's share.
 */
const LIST_MY_ACTIVITY_COST = 2

/**
 * Registers `list_my_activity`: what the caller did across their connected sources in a window,
 * newest first, with a status per source that names the ones to connect.
 */
export function registerListMyActivityTool(
  server: McpServer,
  { execute, principal, organizationId, request }: ListMyActivityToolContext
) {
  server.registerTool(
    'list_my_activity',
    {
      title: 'List my activity',
      description:
        'List what you did across your connected sources in a date window, newest first: Slack messages and Gmail mail you sent or replied to, Google Calendar meetings you attended, Jira issues you created or are assigned, and Confluence pages you created or edited and comments you wrote. Use it for standups, weekly reports and open action items. Defaults to the last 7 days; the window spans at most 92 days. Each item has a documentId for read_document and its url to cite. approximateTime marks a time that is the item’s last update rather than your own action. When truncated is true, call again with nextCursor and the same arguments: pages continue without gaps. sources reports every source: not_connected and reconnect carry connect.url, where you connect that account.',
      inputSchema: listMyActivityMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute(
        'list_my_activity',
        knowledgeOperations.listActivity,
        extra.signal,
        async (registry, signal) => {
          const parsed = listMyActivityMcpSchema.parse(input)
          const result = await listMyActivity.execute({
            principal,
            input: { ...parsed, organizationId, resultSecretRegistry: registry, signal },
            request,
          })
          return projectResult(result, registry)
        },
        LIST_MY_ACTIVITY_COST
      )
  )
}
