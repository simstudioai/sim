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
import { listMyActivity, MAX_ACTIVITY_ACCOUNTS } from '@/lib/sim-search/live/activity'
import { activityCursorAccountCount } from '@/lib/sim-search/live/activity-page'
import { listLiveSearchAccounts } from '@/lib/sim-search/live/application'
import { supportsActivity } from '@/lib/sim-search/live/providers'

interface ListMyActivityToolContext {
  execute: KnowledgeMcpToolRunner
  principal: Principal
  organizationId: string
  request: NextRequest
}

/**
 * What one call costs against the rate limit: one operation per account it reads, since each is
 * a separate provider listing. A lookup that fails charges one, as a call reading nothing would.
 */
async function activityCost(
  principal: Principal,
  organizationId: string,
  source: string | undefined,
  cursor: string | undefined
): Promise<number> {
  /** A continuation reads only the accounts its cursor still names. */
  const continued = cursor ? activityCursorAccountCount(cursor) : undefined
  if (continued !== undefined) return Math.min(MAX_ACTIVITY_ACCOUNTS, Math.max(1, continued))
  try {
    const { accounts } = await listLiveSearchAccounts.execute({
      principal,
      input: { organizationId },
    })
    const read = accounts.filter(
      (account) => supportsActivity(account.provider) && (!source || account.provider === source)
    ).length
    return Math.min(MAX_ACTIVITY_ACCOUNTS, Math.max(1, read))
  } catch {
    return 1
  }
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
        'List what you did across your connected sources in a date window, newest first, each at the time of your own action: Slack messages and Gmail mail you sent (replied when the message answers another), Google Calendar meetings you organized or accepted (attended), Jira issues you created or that were assigned to you, and Confluence pages you created or edited and comments you wrote. Use it for standups, weekly reports and open action items. Defaults to the last 7 days; the window spans at most 92 days. Each item has a documentId for read_document and its url to cite. When truncated is true, call again with nextCursor and the same startDate, endDate and source (topK may change): pages continue without gaps, though a source that failed and recovers on a later page can return entries older than that page. sources reports every source: not_connected and reconnect carry connect.url, where you connect that account.',
      inputSchema: listMyActivityMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) => {
      const requested = listMyActivityMcpSchema.safeParse(input)
      const cost = await activityCost(
        principal,
        organizationId,
        requested.data?.source,
        requested.data?.cursor
      )
      return execute(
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
        cost
      )
    }
  )
}
