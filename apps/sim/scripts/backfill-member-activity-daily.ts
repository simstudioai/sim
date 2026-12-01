#!/usr/bin/env bun

/**
 * Backfill `organization_member_activity_daily` from the history Sim already keeps, so adoption
 * shows the months before the live recorder shipped.
 *
 * - Assistant, agent and Slack days come from the person's own chat questions in
 *   `copilot_messages` (automated task and job turns and benchmark chats excluded), each counted
 *   once even when a forked chat copied it, under the mode it was asked in. Chats the person
 *   later deleted still count: the use happened. A Search MCP `chat` question is
 *   indistinguishable from an in-app Assistant question here, so it counts as `assistant`.
 * - Search MCP days come from `organization_search_mcp_invocation` (rate-limited calls excluded).
 * - The Search page and workflow runs kept no per-person history, so they start at the deploy.
 *
 * Only members of the organization are counted, as the live recorder counts them. Each UTC day in
 * `[--since, --before)` is replaced by its current count in one transaction, so the script is
 * idempotent, resumable by day, and drops counts whose source rows are gone. `--before` must be the first day the live recorder
 * counted whole (the day after the deploy); a day it already counts must not be backfilled.
 *
 * Usage:
 *   cd apps/sim && DATABASE_URL=... bun scripts/backfill-member-activity-daily.ts \
 *     --before=YYYY-MM-DD [--since=YYYY-MM-DD] [--dry-run] [--pause-ms=200]
 */

import { parseArgs } from 'node:util'
import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  member,
  organizationMemberActivityDaily,
  organizationSearchMcpInvocation,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import { type SQL, sql } from 'drizzle-orm'
import { MEMBER_ACTIVITY_RETENTION_DAYS } from '@/lib/organizations/member-activity/retention'

const logger = createLogger('MemberActivityBackfill', { enabled: true, logLevel: 'INFO' })

const DAY_MS = 86_400_000

function parseDay(name: string, raw: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`--${name} must be YYYY-MM-DD`)
  const day = new Date(`${raw}T00:00:00.000Z`)
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw)
    throw new Error(`--${name} must be a calendar date`)
  return day
}

/** One UTC day of chat questions, as (organization, person, day, surface, count, first, last). */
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
    WHERE i.user_id IS NOT NULL AND i.outcome <> 'rate_limited'
      AND i.created_at >= (${from}::timestamp AT TIME ZONE 'UTC')
      AND i.created_at < (${to}::timestamp AT TIME ZONE 'UTC')
    GROUP BY 1, 2, 3, 4`
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      before: { type: 'string' },
      since: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'pause-ms': { type: 'string' },
    },
  })
  if (!values.before) throw new Error('--before is required: the first day the recorder counted')
  const before = parseDay('before', values.before)
  const since = values.since
    ? parseDay('since', values.since)
    : new Date(before.getTime() - MEMBER_ACTIVITY_RETENTION_DAYS * DAY_MS)
  if (since >= before) throw new Error('--since must be before --before')
  const dryRun = values['dry-run']
  const pauseMs = Number.parseInt(values['pause-ms'] ?? '200', 10)

  const countKey = dryRun ? 'wouldWrite' : 'written'
  let rows = 0
  for (let day = since.getTime(); day < before.getTime(); day += DAY_MS) {
    const from = new Date(day).toISOString().slice(0, 10)
    const to = new Date(day + DAY_MS).toISOString().slice(0, 10)
    const activity = sql`${chatActivity(from, to)} UNION ALL ${searchMcpActivity(from, to)}`
    if (dryRun) {
      const [counted] = await db.execute<{ rows: number }>(
        sql`SELECT count(*)::int AS rows FROM (${activity}) a`
      )
      rows += counted?.rows ?? 0
    } else {
      const written = await db.transaction(async (tx) => {
        await tx.execute(sql`
          DELETE FROM ${organizationMemberActivityDaily}
          WHERE day = ${from}::date AND surface IN ('assistant', 'agent', 'slack', 'search_mcp')`)
        return tx.execute(sql`
          INSERT INTO ${organizationMemberActivityDaily}
            (organization_id, user_id, day, surface, event_count, first_at, last_at)
          SELECT * FROM (${activity}) a`)
      })
      rows += written.count
    }
    logger.info('Backfilled day', { day: from, [countKey]: rows })
    await sleep(pauseMs)
  }

  logger.info('Backfill complete', { [countKey]: rows })
  process.exit(0)
}

main().catch((error) => {
  logger.error('Backfill failed', { error })
  process.exit(1)
})
