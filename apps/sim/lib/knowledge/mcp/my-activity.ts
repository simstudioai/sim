import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { listMyActivityMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { OrchestrationError } from '@/lib/core/orchestration/types'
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
        'List what you did across your connected sources in a date window, always newest first, each at its activity time: Slack messages and Gmail mail you sent (replied when the message answers another), Google Calendar meetings you organized or accepted (attended), Jira issues you created or that were assigned to you, Confluence pages you created or edited and comments you wrote, GitHub issues and pull requests you opened (created) and commits you authored (committed), Linear issues you created, Google Drive files you created or edited, and the GitHub issues and pull requests and Linear issues you are involved in or assigned (involved, at their last update, which may be someone else’s). Use it for standups, weekly reports and open action items. Defaults to the last 7 days; the window spans at most 92 days. Each item has a documentId for read_document and, when available, a citationUrl to cite. While nextCursor is present, call again with it and the same startDate, endDate and source (topK may change): pages continue without gaps, though a source that failed and recovers on a later page can return entries older than that page. sources reports every source: not_connected and reconnect carry connect.url, where you connect that account. unsupported names connected sources this listing does not cover; search those for the same dates with the filters each supports. For a colleague’s activity, use search with involving.',
      inputSchema: listMyActivityMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute(
        'list_my_activity',
        knowledgeOperations.listActivity,
        extra.signal,
        async (registry, signal, charge) => {
          const parsed = listMyActivityMcpSchema.parse(input)
          const result = await listMyActivity.execute({
            principal,
            input: {
              ...parsed,
              organizationId,
              resultSecretRegistry: registry,
              signal,
              /**
               * Each account is a separate provider listing: beyond the one operation the call
               * was admitted with, one more per further account, admitted before any is read.
               */
              admitReads: async (accounts) => {
                const rejected = await charge(accounts - 1)
                if (rejected) throw new OrchestrationError('unavailable', rejected)
              },
            },
            request,
          })
          return projectResult(result, registry)
        }
      )
  )
}
