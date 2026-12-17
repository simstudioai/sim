import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  member,
  organizationMemberActivityDaily,
  organizationSearchMcpInvocation,
  workspace,
} from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'
import { API_CHAT_SURFACE } from '@/lib/knowledge/application/chat-history'
import { countedSearchMcpCall } from '@/lib/knowledge/mcp/activity'
import { isInboxTurn } from '@/lib/mothership/inbox/turns'

const DAY_MS = 86_400_000

/**
 * One UTC day of people's own chat questions, as (organization, person, day, surface, count,
 * first, last). Counts what the live recorder counts: a forked chat's copies once, under the
 * mode each question was asked in; automated task and job turns, benchmark chats and inbox email
 * turns (run for an external sender as the workspace owner), including their forked copies,
 * never, though what a person types into an inbox chat afterwards is theirs. Chats the person later
 * deleted still count: the use happened. Chats started over the API are left out, since their
 * questions were counted as API use when asked. No question says where it was asked, so one asked
 * over the API in a chat started elsewhere counts here as Assistant use too.
 */
function chatActivity(from: string, to: string): SQL {
  return sql`
    SELECT org.organization_id, c.user_id, m.created_at::date AS day,
      CASE
        WHEN c.external_conversation_key LIKE 'slack:%' THEN 'slack'
        WHEN c.organization_id IS NOT NULL AND coalesce(
          m.content->>'requestMode', c.config->>'conversationMode', 'assistant'
        ) = 'assistant' THEN 'assistant'
        ELSE 'agent'
      END AS surface,
      count(DISTINCT m.message_id)::int AS event_count,
      min(m.created_at) AT TIME ZONE 'UTC' AS first_at,
      max(m.created_at) AT TIME ZONE 'UTC' AS last_at
    FROM ${copilotMessages} m
    JOIN ${copilotChats} c ON c.id = m.chat_id
    LEFT JOIN ${workspace} w ON w.id = c.workspace_id
    CROSS JOIN LATERAL (SELECT coalesce(c.organization_id, w.organization_id) AS organization_id) org
    JOIN ${member} mb ON mb.user_id = c.user_id AND mb.organization_id = org.organization_id
    WHERE m.role = 'user' AND m.deleted_at IS NULL
      AND m.created_at >= ${from}::timestamp AND m.created_at < ${to}::timestamp
      AND m.content->>'origin' IS NULL
      AND c.config->'benchmark' IS NULL
      AND c.config->>'surface' IS DISTINCT FROM ${API_CHAT_SURFACE}
      AND NOT ${isInboxTurn(sql`m.created_at`, sql`m.message_id`)}
    GROUP BY 1, 2, 3, 4`
}

/** One UTC day of Search MCP calls by members, in the same shape as {@link chatActivity}. */
function searchMcpActivity(from: string, to: string): SQL {
  return sql`
    SELECT i.organization_id, i.user_id, (i.created_at AT TIME ZONE 'UTC')::date AS day,
      'search_mcp' AS surface, count(*)::int AS event_count,
      min(i.created_at) AS first_at, max(i.created_at) AS last_at
    FROM ${organizationSearchMcpInvocation} i
    JOIN ${member} mb ON mb.user_id = i.user_id AND mb.organization_id = i.organization_id
    WHERE i.user_id IS NOT NULL AND ${countedSearchMcpCall(sql`i.outcome`)}
      AND i.created_at >= (${from}::timestamp AT TIME ZONE 'UTC')
      AND i.created_at < (${to}::timestamp AT TIME ZONE 'UTC')
    GROUP BY 1, 2, 3, 4`
}

/** The UTC days `[since, before)` a backfill covers, as `YYYY-MM-DD`. */
export function backfillDays(since: Date, before: Date): string[] {
  const days: string[] = []
  for (let day = since.getTime(); day < before.getTime(); day += DAY_MS)
    days.push(new Date(day).toISOString().slice(0, 10))
  return days
}

/**
 * Replaces one UTC day's backfilled surfaces with the history's current count, in one
 * transaction, so a rerun writes the same rows and drops counts whose source rows are gone.
 * Returns the rows written, or with `dryRun` the rows it would write.
 */
export async function backfillMemberActivityDay(day: string, dryRun = false): Promise<number> {
  const to = new Date(new Date(`${day}T00:00:00.000Z`).getTime() + DAY_MS)
    .toISOString()
    .slice(0, 10)
  const activity = sql`${chatActivity(day, to)} UNION ALL ${searchMcpActivity(day, to)}`
  if (dryRun) {
    const [counted] = await db.execute<{ rows: number }>(
      sql`SELECT count(*)::int AS rows FROM (${activity}) a`
    )
    return counted?.rows ?? 0
  }
  const written = await db.transaction(async (tx) => {
    await tx.execute(sql`
      DELETE FROM ${organizationMemberActivityDaily}
      WHERE day = ${day}::date AND surface IN ('assistant', 'agent', 'slack', 'search_mcp')`)
    return tx.execute(sql`
      INSERT INTO ${organizationMemberActivityDaily}
        (organization_id, user_id, day, surface, event_count, first_at, last_at)
      SELECT * FROM (${activity}) a`)
  })
  return written.count
}
