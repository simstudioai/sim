import { dbFor } from '@sim/db'
import { organizationMemberActivityDaily, organizationSearchMcpInvocation } from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'

const cleanupDb = dbFor('cleanup')

/** Daily counts are kept 400 days, so a year compares with the same weeks of the year before. */
export const MEMBER_ACTIVITY_RETENTION_DAYS = 400
export const SEARCH_MCP_INVOCATION_RETENTION_DAYS = 270

const DAY_MS = 86_400_000
const DELETE_BATCH = 5_000
/** Stops admitting batches before the cron's 60-second request timeout. */
const SWEEP_BUDGET_MS = 45_000

/** Runs a `LIMIT DELETE_BATCH` delete until it comes up short or the deadline passes. */
async function drain(statement: SQL, deadline: number): Promise<number> {
  let total = 0
  while (Date.now() < deadline) {
    const { count } = await cleanupDb.execute(statement)
    total += count
    if (count < DELETE_BATCH) break
  }
  return total
}

/**
 * Removes adoption history past its retention: daily member activity older than
 * {@link MEMBER_ACTIVITY_RETENTION_DAYS} and Search MCP invocations older than
 * {@link SEARCH_MCP_INVOCATION_RETENTION_DAYS}. Batched by age index and time-boxed, so a backlog
 * drains over several runs without one long transaction.
 */
export async function sweepActivityHistory(now = new Date()) {
  const deadline = Date.now() + SWEEP_BUDGET_MS
  const dayCutoff = new Date(now.getTime() - MEMBER_ACTIVITY_RETENTION_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10)
  const invocationCutoff = new Date(
    now.getTime() - SEARCH_MCP_INVOCATION_RETENTION_DAYS * DAY_MS
  ).toISOString()

  const memberActivityDays = await drain(
    sql`
      DELETE FROM ${organizationMemberActivityDaily} AS d
      USING (
        SELECT organization_id, day, surface, user_id FROM ${organizationMemberActivityDaily}
        WHERE day < ${dayCutoff}::date
        LIMIT ${DELETE_BATCH}
      ) AS old
      WHERE d.organization_id = old.organization_id AND d.day = old.day
        AND d.surface = old.surface AND d.user_id = old.user_id`,
    deadline
  )
  const searchMcpInvocations = await drain(
    sql`
      DELETE FROM ${organizationSearchMcpInvocation}
      WHERE id IN (
        SELECT id FROM ${organizationSearchMcpInvocation}
        WHERE created_at < ${invocationCutoff}::timestamptz
        LIMIT ${DELETE_BATCH}
      )`,
    deadline
  )
  return { memberActivityDays, searchMcpInvocations, deadlineReached: Date.now() >= deadline }
}
