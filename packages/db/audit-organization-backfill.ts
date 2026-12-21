import { createLogger } from '@sim/logger'
import { getPostgresCancellationReason } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { Sql } from 'postgres'

const logger = createLogger('AuditOrganizationBackfill', { enabled: true, logLevel: 'INFO' })

export interface AuditOrganizationBackfillOptions {
  /**
   * Only entries written before this time, when every server began storing the organization itself.
   * One left empty since then is in no organization, even if its workspace has joined one.
   */
  writtenBefore: Date
  /** Where to start: 0, or the `nextBlock` of a pass that stopped early. */
  startBlock?: number
  /** Table blocks read, and their rows written, by one statement. */
  batchBlocks?: number
  /** Pause after each batch that wrote rows, which bounds the write load and replica lag. */
  pauseMs?: number
  /** Epoch milliseconds after which no further batch starts. */
  deadline?: number
}

interface AuditOrganizationBackfillResult {
  done: boolean
  updated: number
  /** The first block not yet read; where to resume when `done` is false. */
  nextBlock: number
  endBlock: number
  /** `deadline`, or the Postgres reason a batch was cancelled for. */
  stoppedBy?: string
}

/**
 * Stores each audit entry's organization where it is missing, by the rule new entries are written
 * with (`owningOrganization` in `@sim/audit`): its workspace's, or the one an organization-level
 * entry names. An older entry gets the organization its workspace is in now, the only one known.
 *
 * Reads the table in physical order, since entry ids are random and following them would touch a
 * different block for every row. An entry another update moves behind the walk is left for the next
 * pass, which skips everything already filled: repeat until a pass updates nothing.
 */
export async function backfillAuditOrganizations(
  sql: Sql,
  {
    writtenBefore,
    startBlock = 0,
    batchBlocks = 100,
    pauseMs = 500,
    deadline,
  }: AuditOrganizationBackfillOptions
): Promise<AuditOrganizationBackfillResult> {
  if (!Number.isInteger(batchBlocks) || batchBlocks < 1) {
    throw new Error('batchBlocks must be a positive integer')
  }
  const [{ blocks }] = await sql<{ blocks: number }[]>`
    SELECT (pg_relation_size('audit_log') / current_setting('block_size')::int)::int AS blocks
  `
  const result: AuditOrganizationBackfillResult = {
    done: false,
    updated: 0,
    nextBlock: startBlock,
    endBlock: blocks,
  }

  while (result.nextBlock < blocks) {
    if (deadline !== undefined && Date.now() >= deadline) {
      result.stoppedBy = 'deadline'
      return result
    }
    const until = Math.min(result.nextBlock + batchBlocks, blocks)
    let updated: number
    try {
      updated = await fillBlocks(sql, writtenBefore, result.nextBlock, until)
    } catch (error) {
      const reason = getPostgresCancellationReason(error)
      if (!reason) throw error
      result.stoppedBy = reason
      return result
    }
    result.nextBlock = until
    result.updated += updated
    logger.info('Audit organization batch finished', { ...result })
    if (updated > 0 && pauseMs > 0) await sleep(pauseMs)
  }
  result.done = true
  return result
}

function fillBlocks(sql: Sql, writtenBefore: Date, from: number, until: number): Promise<number> {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', '5s', true),
      set_config('statement_timeout', '60s', true)`
    const { count } = await tx`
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
        FROM audit_log AS entry
        LEFT JOIN workspace ON workspace.id = entry.workspace_id
        WHERE entry.ctid >= ${`(${from},0)`}::tid AND entry.ctid < ${`(${until},0)`}::tid
          AND entry.organization_id IS NULL AND entry.created_at < ${writtenBefore.toISOString()}::timestamp
      ) AS owned
      WHERE audit_log.id = owned.id
        AND audit_log.organization_id IS NULL
        AND owned.organization_id IS NOT NULL
    `
    return count
  })
}
