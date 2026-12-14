import { dbReplica } from '@sim/db'
import { copilotChats, copilotMessages, organizationSearchMcpInvocation } from '@sim/db/schema'
import { assertValidTimezone } from '@sim/utils/timezone'
import { sql } from 'drizzle-orm'
import { conversationModeSelection } from '@/lib/mothership/chat/intent'

interface SearchActivityOwner {
  organizationId: string
  userId: string
}

interface SearchActivityWindow {
  start: Date
  end: Date
}

type SearchDayRow = Record<string, unknown> & { day: string; searches: string | number }

/**
 * One person's Sim Search searches in one organization, counted per calendar day of `timezone`
 * (`YYYY-MM-DD`) over the half-open window. No single table logs every search, so this reads the
 * two records that exist:
 *
 * - Assistant questions: user turns in the person's organization chats whose mode is Assistant,
 *   from `copilot_messages`. A turn carries its own `requestMode`; one saved before turns carried
 *   it takes its chat's mode. This covers the Platform's Assistant (Search's Assistant and an
 *   Assistant chat), Slack Search, which saves each DM question as a turn of the asker's chat, and
 *   the Search MCP server's `chat` tool, which saves its question once the answer is saved.
 *   Automation-opened turns (`origin`) and steering folded into a running turn are not questions.
 * - MCP searches: the Search MCP server's successful `search` calls attributed to the person,
 *   from `organization_search_mcp_invocation`.
 *
 * Not counted, because nothing records them one by one: the Platform Search field's keyword
 * searches (Home's Search composer opens one), whose history keeps only the latest distinct
 * queries; and MCP calls made with a workspace API key, which name no person. Knowledge base search
 * (`/api/v2/knowledge/search`, workflow blocks) is a separate product and not Sim Search.
 *
 * The organization member-activity rollup (`organization_member_activity_daily`) also counts
 * searches, but as totals per UTC day, which cannot be regrouped into the viewer's calendar days;
 * so this reads the per-event records instead of it.
 */
export async function readSearchesByDay(
  owner: SearchActivityOwner,
  window: SearchActivityWindow,
  timezone: string
): Promise<Map<string, number>> {
  assertValidTimezone(timezone)
  const start = window.start.toISOString()
  const end = window.end.toISOString()
  const rows = await dbReplica.execute<SearchDayRow>(sql`
    SELECT to_char(searched.local_at, 'YYYY-MM-DD') AS day, count(*) AS searches
    FROM (
      SELECT (${copilotMessages.createdAt} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone} AS local_at
      FROM ${copilotMessages}
      JOIN ${copilotChats} ON ${copilotChats.id} = ${copilotMessages.chatId}
      WHERE ${copilotChats.userId} = ${owner.userId}
        AND ${copilotChats.organizationId} = ${owner.organizationId}
        AND ${copilotMessages.role} = 'user'
        AND ${copilotMessages.deletedAt} IS NULL
        AND ${copilotMessages.createdAt} >= (${start}::timestamptz AT TIME ZONE 'UTC')
        AND ${copilotMessages.createdAt} < (${end}::timestamptz AT TIME ZONE 'UTC')
        AND NOT (${copilotMessages.content} ? 'steering')
        AND NOT (${copilotMessages.content} ? 'origin')
        AND coalesce(${copilotMessages.content}->>'requestMode', ${conversationModeSelection}) = 'assistant'
      UNION ALL
      SELECT ${organizationSearchMcpInvocation.createdAt} AT TIME ZONE ${timezone}
      FROM ${organizationSearchMcpInvocation}
      WHERE ${organizationSearchMcpInvocation.organizationId} = ${owner.organizationId}
        AND ${organizationSearchMcpInvocation.userId} = ${owner.userId}
        AND ${organizationSearchMcpInvocation.toolName} = 'search'
        AND ${organizationSearchMcpInvocation.outcome} = 'success'
        AND ${organizationSearchMcpInvocation.createdAt} >= ${start}::timestamptz
        AND ${organizationSearchMcpInvocation.createdAt} < ${end}::timestamptz
    ) searched
    GROUP BY 1
  `)
  return new Map(rows.map((row) => [row.day, Number(row.searches)]))
}
