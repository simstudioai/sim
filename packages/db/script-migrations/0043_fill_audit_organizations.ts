import type { ScriptMigration } from '@sim/db/script-migrations/types'
import { createLogger } from '@sim/logger'
import { getTransientDatabaseFailure } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'
import type { Sql } from 'postgres'

const logger = createLogger('FillAuditOrganizations', { enabled: true, logLevel: 'INFO' })

interface FillResult {
  /** Entries without an organization that were read, those in no organization included. */
  read: number
  updated: number
}

/** An entry's place in the walk: when it was written, to the millisecond, then its id. */
interface Position {
  writtenAt: string
  id: string
}

const MAX_BATCH_ATTEMPTS = 5

/**
 * Deleting a user or workspace clears its entries' references in an order of its own, which can
 * deadlock with a batch, and a busy table can time a batch out. A batch Postgres cancelled wrote
 * nothing, so it runs again whole.
 */
async function retryTransient<T>(batch: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await batch()
    } catch (error) {
      const failure = getTransientDatabaseFailure(error)
      if (attempt >= MAX_BATCH_ATTEMPTS || (failure !== 'capacity' && failure !== 'conflict')) {
        throw error
      }
      logger.warn('Audit organization batch failed transiently, retrying', { attempt, failure })
      await sleep(backoffWithJitter(attempt, null, { baseMs: 200, maxMs: 5_000 }))
    }
  }
}

/**
 * The earliest entry with a stored organization, or undefined when none has one. Reads the first
 * entry of each organization, a few index probes per organization, instead of the whole table.
 */
async function firstStoredEntry(sql: Sql): Promise<Position | undefined> {
  const [row] = await sql<Position[]>`
    WITH RECURSIVE stored AS (
      (SELECT organization_id FROM audit_log WHERE organization_id IS NOT NULL
        ORDER BY organization_id LIMIT 1)
      UNION ALL
      SELECT (SELECT later.organization_id FROM audit_log AS later
          WHERE later.organization_id > stored.organization_id
          ORDER BY later.organization_id LIMIT 1)
      FROM stored
      WHERE stored.organization_id IS NOT NULL
    )
    SELECT earliest.written_at::text AS "writtenAt", earliest.id
    FROM stored
    CROSS JOIN LATERAL (
      SELECT date_trunc('milliseconds', created_at) AS written_at, id FROM audit_log
      WHERE audit_log.organization_id = stored.organization_id
      ORDER BY date_trunc('milliseconds', created_at), id
      LIMIT 1
    ) AS earliest
    ORDER BY earliest.written_at, earliest.id
    LIMIT 1
  `
  return row
}

/** Fills the entries without one just before `before`, newest first; undefined once there are none. */
async function fillBatch(
  sql: Sql,
  before: Position,
  batchSize: number
): Promise<(FillResult & Position) | undefined> {
  const [batch] = await sql<(FillResult & Position)[]>`
    WITH entry AS MATERIALIZED (
      SELECT id, date_trunc('milliseconds', created_at) AS written_at, workspace_id, metadata,
        resource_type, resource_id
      FROM audit_log
      WHERE organization_id IS NULL
        AND (date_trunc('milliseconds', created_at), id)
          < (${before.writtenAt}::text::timestamp, ${before.id})
      ORDER BY organization_id DESC, date_trunc('milliseconds', created_at) DESC, id DESC
      LIMIT ${batchSize}
    ), filled AS (
      UPDATE audit_log
      SET organization_id = owned.organization_id
      FROM (
        SELECT entry.id,
          CASE
            WHEN entry.workspace_id IS NOT NULL THEN workspace.organization_id
            WHEN jsonb_typeof(entry.metadata -> 'organizationId') = 'string'
              AND entry.metadata ->> 'organizationId' <> ''
              THEN entry.metadata ->> 'organizationId'
            WHEN entry.resource_type = 'organization' THEN entry.resource_id
          END AS organization_id
        FROM entry
        LEFT JOIN workspace ON workspace.id = entry.workspace_id
      ) AS owned
      WHERE audit_log.id = owned.id
        AND audit_log.organization_id IS NULL
        AND owned.organization_id IS NOT NULL
      RETURNING audit_log.id
    )
    SELECT (SELECT count(*)::int FROM entry) AS read,
      (SELECT count(*)::int FROM filled) AS updated,
      written_at::text AS "writtenAt", id
    FROM entry
    ORDER BY written_at, id
    LIMIT 1
  `
  return batch
}

/**
 * Stores the organization of each audit entry written before servers began storing it, by the rule
 * new entries are written with (`owningOrganization` in `@sim/audit`): its workspace's, or the one
 * an organization-level entry names. An older entry gets the organization its workspace is in now,
 * the only one known. An entry written since without one is in no organization, even if its
 * workspace joined one later.
 *
 * Servers began storing it at the earliest entry that has one. The walk goes back from there,
 * newest first, through `audit_log_organization_created_at_id_idx` in an order no update changes,
 * and reads only the entries without one; only those without a workspace have their metadata read.
 * An entry it fills is then the earliest with one, so a run stopped partway and started again
 * carries on from where it stopped. Ordering by the null `organization_id` too is what lets the
 * planner take that order from the index.
 */
export async function fillAuditOrganizations(sql: Sql, batchSize = 2_000): Promise<FillResult> {
  const result: FillResult = { read: 0, updated: 0 }
  let before: Position = (await retryTransient(() => firstStoredEntry(sql))) ?? {
    writtenAt: 'infinity',
    id: '',
  }
  for (;;) {
    const batch = await retryTransient(() => fillBatch(sql, before, batchSize))
    if (!batch) return result
    result.read += batch.read
    result.updated += batch.updated
    before = { writtenAt: batch.writtenAt, id: batch.id }
    logger.info('Audit organization batch finished', { ...result, ...before })
  }
}

/**
 * During `migrate`, before any server that reads the column starts. It never defers, because an
 * entry left empty is missing from its organization's log.
 */
export const fillAuditOrganizationsMigration: ScriptMigration = {
  name: '0043_fill_audit_organizations',
  async up(sql) {
    logger.info('Audit organizations filled', { ...(await fillAuditOrganizations(sql)) })
  },
}
