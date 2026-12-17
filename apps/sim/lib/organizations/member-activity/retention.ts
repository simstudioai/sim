import { dbFor } from '@sim/db'
import {
  organizationMemberActivityDaily,
  organizationSearchIntegrationDaily,
  organizationSearchMcpInvocation,
  peopleDirectoryChange,
} from '@sim/db/schema'
import { getPostgresCancellationReason } from '@sim/utils/errors'
import { type SQL, sql } from 'drizzle-orm'
import { DIRECTORY_CHANGE_RETENTION_DAYS } from '@/lib/people/changes'

const cleanupDb = dbFor('cleanup')

/**
 * Adoption history is kept 400 days, so a year compares with the same weeks of the year before.
 * Daily counts, Search integration counts and Search MCP call metadata share it, so no period can
 * show Search use whose breakdown has already been swept.
 */
export const ADOPTION_HISTORY_RETENTION_DAYS = 400

const DAY_MS = 86_400_000
const DELETE_BATCH = 5_000
/**
 * Each table's share of the cron's 60-second request timeout, so a backlog in one never starves
 * the others. A batch cannot outlast its table's remaining share.
 */
const TABLE_BUDGET_MS = 15_000
/**
 * Directory changes are usually a few rows a day per organization. A directory emptied and
 * restored, or reorganized, writes about twice its size in a day, which this share drains over a
 * few runs.
 */
const DIRECTORY_CHANGE_BUDGET_MS = 5_000

/** Runs a `LIMIT DELETE_BATCH` delete until it comes up short or the table's budget is spent. */
async function drain(
  statement: SQL,
  budgetMs = TABLE_BUDGET_MS
): Promise<{ deleted: number; finished: boolean }> {
  const deadline = Date.now() + budgetMs
  let deleted = 0
  for (let remaining = budgetMs; remaining > 0; remaining = deadline - Date.now()) {
    let count: number
    try {
      ;({ count } = await cleanupDb.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.ceil(remaining)}`))
        return tx.execute(statement)
      }))
    } catch (error) {
      /** The batch rolled back; earlier batches stand, and the next run picks up the rest. */
      if (getPostgresCancellationReason(error) === 'statement_timeout')
        return { deleted, finished: false }
      throw error
    }
    deleted += count
    if (count < DELETE_BATCH) return { deleted, finished: true }
  }
  return { deleted, finished: false }
}

/**
 * Removes adoption history older than {@link ADOPTION_HISTORY_RETENTION_DAYS}: daily member
 * activity, daily Search integration counts and Search MCP invocations; and People directory
 * changes older than {@link DIRECTORY_CHANGE_RETENTION_DAYS}, details of people who left included.
 * Batched by age index and time-boxed per table, so a backlog drains over several runs without one
 * long transaction.
 */
export async function sweepActivityHistory(now = new Date()) {
  const cutoff = new Date(now.getTime() - ADOPTION_HISTORY_RETENTION_DAYS * DAY_MS)
  const dayCutoff = cutoff.toISOString().slice(0, 10)
  // Whole UTC days, as the daily counts keep them, so a kept day keeps its Search MCP breakdown.
  const invocationCutoff = `${dayCutoff}T00:00:00.000Z`

  const memberActivityDays = await drain(
    sql`
      DELETE FROM ${organizationMemberActivityDaily} AS d
      USING (
        SELECT organization_id, day, surface, user_id FROM ${organizationMemberActivityDaily}
        WHERE day < ${dayCutoff}::date
        LIMIT ${DELETE_BATCH}
      ) AS old
      WHERE d.organization_id = old.organization_id AND d.day = old.day
        AND d.surface = old.surface AND d.user_id = old.user_id`
  )
  const searchIntegrationDays = await drain(
    sql`
      DELETE FROM ${organizationSearchIntegrationDaily} AS d
      USING (
        SELECT organization_id, day, surface, connector_type, user_id
        FROM ${organizationSearchIntegrationDaily}
        WHERE day < ${dayCutoff}::date
        LIMIT ${DELETE_BATCH}
      ) AS old
      WHERE d.organization_id = old.organization_id AND d.day = old.day
        AND d.surface = old.surface AND d.connector_type = old.connector_type
        AND d.user_id = old.user_id`
  )
  const searchMcpInvocations = await drain(
    sql`
      DELETE FROM ${organizationSearchMcpInvocation}
      WHERE id IN (
        SELECT id FROM ${organizationSearchMcpInvocation}
        WHERE created_at < ${invocationCutoff}::timestamptz
        LIMIT ${DELETE_BATCH}
      )`
  )
  const changeCutoff = new Date(now.getTime() - DIRECTORY_CHANGE_RETENTION_DAYS * DAY_MS)
  const directoryChanges = await drain(
    sql`
      DELETE FROM ${peopleDirectoryChange}
      WHERE id IN (
        SELECT id FROM ${peopleDirectoryChange}
        WHERE published_at < ${changeCutoff.toISOString()}::timestamp
        LIMIT ${DELETE_BATCH}
      )`,
    DIRECTORY_CHANGE_BUDGET_MS
  )
  return {
    memberActivityDays: memberActivityDays.deleted,
    searchIntegrationDays: searchIntegrationDays.deleted,
    searchMcpInvocations: searchMcpInvocations.deleted,
    directoryChanges: directoryChanges.deleted,
    finished:
      memberActivityDays.finished &&
      searchIntegrationDays.finished &&
      searchMcpInvocations.finished &&
      directoryChanges.finished,
  }
}
