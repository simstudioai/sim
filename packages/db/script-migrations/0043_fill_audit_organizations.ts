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

/** The last entry read, in the order the walk follows. */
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
 * When servers began storing each entry's organization: the earliest entry that has one, or
 * undefined when none does. An entry written since then without one is in no organization, even if
 * its workspace joined one later. Reads the first entry of each organization, a few index probes
 * per organization, instead of the whole table.
 */
async function organizationsStoredFrom(sql: Sql): Promise<string | undefined> {
  const [row] = await sql<{ storedFrom: string | null }[]>`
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
    SELECT min(earliest.written_at)::text AS "storedFrom"
    FROM stored
    CROSS JOIN LATERAL (
      SELECT date_trunc('milliseconds', created_at) AS written_at FROM audit_log
      WHERE audit_log.organization_id = stored.organization_id
      ORDER BY date_trunc('milliseconds', created_at), id
      LIMIT 1
    ) AS earliest
  `
  return row?.storedFrom ?? undefined
}

/** Fills the next entries after `after` written before `before`; undefined once there are none. */
async function fillBatch(
  sql: Sql,
  after: Position,
  before: string,
  batchSize: number
): Promise<(FillResult & Position) | undefined> {
  const [batch] = await sql<(FillResult & Position)[]>`
    WITH entry AS MATERIALIZED (
      SELECT id, date_trunc('milliseconds', created_at) AS written_at, workspace_id, metadata,
        resource_type, resource_id
      FROM audit_log
      WHERE organization_id IS NULL
        AND (date_trunc('milliseconds', created_at), id)
          > (${after.writtenAt}::text::timestamp, ${after.id})
        AND date_trunc('milliseconds', created_at) < ${before}::text::timestamp
      ORDER BY organization_id, date_trunc('milliseconds', created_at), id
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
    ORDER BY written_at DESC, id DESC
    LIMIT 1
  `
  return batch
}

/**
 * Stores the organization of each audit entry written before servers began storing it, by the rule
 * new entries are written with (`owningOrganization` in `@sim/audit`): its workspace's, or the one
 * an organization-level entry names. An older entry gets the organization its workspace is in now,
 * the only one known.
 *
 * Walks only the entries without one written before then, through
 * `audit_log_organization_created_at_id_idx` in an order no update changes, so one pass is
 * complete, and only those without a workspace have their metadata read. Ordering by the null
 * `organization_id` too is what lets the planner take that order from the index.
 */
export async function fillAuditOrganizations(sql: Sql, batchSize = 2_000): Promise<FillResult> {
  const result: FillResult = { read: 0, updated: 0 }
  const before = (await retryTransient(() => organizationsStoredFrom(sql))) ?? 'infinity'
  let after: Position = { writtenAt: '-infinity', id: '' }
  for (;;) {
    const batch = await retryTransient(() => fillBatch(sql, after, before, batchSize))
    if (!batch) return result
    result.read += batch.read
    result.updated += batch.updated
    after = { writtenAt: batch.writtenAt, id: batch.id }
    logger.info('Audit organization batch finished', { ...result, ...after })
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
