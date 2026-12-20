import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { getPostgresCancellationReason, isPostgresBatchTimeout } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { Sql } from 'postgres'
import { sealStoredJson } from './sealed-json'
import { quoteIdentifier } from './sealed-text-backfill'
import type { SecretLeafShape } from './secret-leaves'

const logger = createLogger('WorkflowSecretBackfill', { enabled: true, logLevel: 'INFO' })

/** A sealed JSON column a backfill rewrites, and how to read its rows. */
export interface SealedJsonColumn {
  table: string
  column: string
  dataType: 'json' | 'jsonb'
  shape: SecretLeafShape
  /** The row id's SQL type; `uuid` ids page from the nil uuid and are cast on the way back. */
  idType?: 'text' | 'uuid'
  /** A column naming each row's block type (`workflow_blocks.type`), so its own secrets seal too. */
  blockTypeColumn?: string
  /** An extra filter on the rows to visit, as raw SQL over the table's own columns. */
  where?: string
}

export interface SealedJsonBackfillOptions {
  /** The key to seal with, which the caller has checked against the fleet's key id. */
  key: Buffer
  /** Counts the rows that would change without writing any. */
  dryRun?: boolean
  /** Most rows read in one batch. */
  batchSize?: number
  /**
   * Most stored (compressed, `pg_column_size`) bytes read in one batch; a row larger than this is
   * read alone. Bounds the memory a batch holds, since each row is parsed, walked and
   * re-serialized.
   */
  maxBatchBytes?: number
  /** Pause after each batch that rewrote rows, which keeps the backfill off the write path's latency. */
  pauseMs?: number
  /** Resume after this row id (the `lastId` a stopped pass returned). */
  afterId?: string
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
  /** Lock timeout each write sets on itself. */
  lockTimeout?: string
  /**
   * Statement timeout each batch's reads and write set on themselves, rather than inheriting the
   * connection role's, since one stored row can take minutes to read and rewrite.
   */
  statementTimeout?: string
  /**
   * Return, with `done: false` and the last committed `lastId`, instead of throwing when a batch's
   * read or write hits its lock or statement timeout, so a manual run can resume where it stopped.
   */
  stopOnTimeout?: boolean
}

export interface SealedJsonBackfillResult {
  scanned: number
  pending: number
  updated: number
  /**
   * Rows holding a value sealed under another key. That value is left as it is; the row's other
   * secrets are still sealed.
   */
  foreignKey: number
  /** The last row id whose batch finished; pass it as `afterId` to resume. */
  lastId: string
  done: boolean
  /** Why a pass stopped early (`deadline`, or the Postgres timeout a batch hit). */
  stoppedBy?: string
}

interface StoredRow {
  id: string
  stored: string
  block_type: string | null
}

const ENVELOPE_KEY_IDS = /enc:v1:([0-9a-f]{8}):[0-9a-f]{24}:(?:[0-9a-f]{2})*:[0-9a-f]{32}/g
const NIL_UUID = '00000000-0000-0000-0000-000000000000'
/**
 * The default stored-byte cap. `pg_column_size` counts compressed bytes and JSON compresses a few
 * times over, so this bounds a batch's text to tens of MB.
 */
const DEFAULT_MAX_BATCH_BYTES = 8 * 1024 * 1024

/** Whether `text` holds an envelope sealed under a key other than `keyId`, at any depth. */
function holdsForeignEnvelope(text: string, keyId: string): boolean {
  for (const match of text.matchAll(ENVELOPE_KEY_IDS)) if (match[1] !== keyId) return true
  return false
}

/** The ids of the next batch: up to `batchSize` rows, cut where their stored bytes pass the cap. */
export function takeWithinBytes(
  sizes: { id: string; size: number }[],
  maxBatchBytes: number
): string[] {
  const ids: string[] = []
  let bytes = 0
  for (const { id, size } of sizes) {
    if (ids.length > 0 && bytes + size > maxBatchBytes) break
    ids.push(id)
    bytes += size
  }
  return ids
}

/**
 * Seals the literal secrets of one sealed JSON column stored before its writes were sealed.
 * Idempotent and resumable: a row already in the target form is skipped, and a pass stopped by its
 * deadline (or, with `stopOnTimeout`, a timeout) returns the id to resume after. Batches are capped
 * by stored bytes so one large row is read alone. Each row is rewritten only while its stored JSON
 * is still what this pass read, so a concurrent writer wins.
 * A value sealed under another key is left as it is (and its row counted); the rest of the row is
 * still sealed.
 */
export async function backfillSealedJsonColumn(
  sql: Sql,
  target: SealedJsonColumn,
  {
    key,
    dryRun = false,
    batchSize = 200,
    maxBatchBytes = DEFAULT_MAX_BATCH_BYTES,
    pauseMs = 100,
    afterId,
    deadline,
    lockTimeout = '5s',
    statementTimeout = '30s',
    stopOnTimeout = false,
  }: SealedJsonBackfillOptions
): Promise<SealedJsonBackfillResult> {
  const keyId = sealingKeyId(key)
  const idType = target.idType ?? 'text'
  const table = quoteIdentifier(target.table)
  const column = quoteIdentifier(target.column)
  const blockType = target.blockTypeColumn ? quoteIdentifier(target.blockTypeColumn) : 'NULL::text'
  const filter = target.where ? `AND (${target.where})` : ''
  const result: SealedJsonBackfillResult = {
    scanned: 0,
    pending: 0,
    updated: 0,
    foreignKey: 0,
    lastId: afterId ?? (idType === 'uuid' ? NIL_UUID : ''),
    done: false,
  }

  for (;;) {
    let batch: { ids: string[]; rows: StoredRow[] } | null
    try {
      batch = await sql.begin(async (tx) => {
        await tx`SELECT set_config('statement_timeout', ${statementTimeout}, true)`
        const sizes = await tx.unsafe<{ id: string; size: number }[]>(
          `SELECT id::text AS id, pg_column_size(${column})::bigint AS size FROM ${table}
           WHERE ${table}.id > $1::${idType} AND ${column} IS NOT NULL ${filter}
           ORDER BY ${table}.id LIMIT $2`,
          [result.lastId, batchSize]
        )
        if (sizes.length === 0) return null
        const ids = takeWithinBytes(
          sizes.map((row) => ({ id: row.id, size: Number(row.size) })),
          maxBatchBytes
        )
        const rows = await tx.unsafe<StoredRow[]>(
          `SELECT id::text AS id, ${column}::text AS stored, ${blockType} AS block_type FROM ${table}
           WHERE ${table}.id = ANY($1::text[]::${idType}[]) ORDER BY ${table}.id`,
          [ids]
        )
        return { ids, rows }
      })
    } catch (error) {
      if (!stopOnTimeout || !isPostgresBatchTimeout(error)) throw error
      result.stoppedBy = getPostgresCancellationReason(error)
      break
    }
    if (!batch) {
      result.done = true
      break
    }
    const { ids, rows } = batch

    const changes: { id: string; stored: string; next: string }[] = []
    for (const row of rows) {
      if (holdsForeignEnvelope(row.stored, keyId)) result.foreignKey += 1
      const value: unknown = JSON.parse(row.stored)
      const next = sealStoredJson(value, target.shape, key, row.block_type ?? undefined)
      if (next === value) continue
      changes.push({ id: row.id, stored: row.stored, next: JSON.stringify(next) })
    }

    if (changes.length > 0 && !dryRun) {
      try {
        const updated = await sql.begin(async (tx) => {
          await tx`SELECT set_config('lock_timeout', ${lockTimeout}, true),
            set_config('statement_timeout', ${statementTimeout}, true)`
          return tx.unsafe<{ id: string }[]>(
            `UPDATE ${table} AS target SET ${column} = change.next::${target.dataType}
             FROM unnest($1::text[], $2::text[], $3::text[]) AS change(id, stored, next)
             WHERE target.id = change.id::${idType} AND target.${column}::text = change.stored
             RETURNING target.id`,
            [
              changes.map((change) => change.id),
              changes.map((change) => change.stored),
              changes.map((change) => change.next),
            ]
          )
        })
        result.updated += updated.length
      } catch (error) {
        if (!stopOnTimeout || !isPostgresBatchTimeout(error)) throw error
        result.stoppedBy = getPostgresCancellationReason(error)
        break
      }
    }
    result.pending += changes.length
    result.scanned += ids.length
    result.lastId = ids[ids.length - 1]

    logger.info('Sealed JSON batch processed', {
      table: target.table,
      column: target.column,
      dryRun,
      batchRows: ids.length,
      ...result,
    })
    if (pauseMs > 0 && changes.length > 0 && !dryRun) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) {
      result.stoppedBy = 'deadline'
      break
    }
  }

  return result
}

/**
 * Every sealed JSON column a backfill pass may target, keyed by the name operators pass. Webhook
 * configs and MCP headers are sealed during `migrate`; the rest are large and run as a manual,
 * resumable pass (the `seal-workflow-secrets` task, or `db:seal-workflow-secrets`). Live paused
 * runs come first.
 */
export const WORKFLOW_SECRET_TARGETS = {
  webhook_configs: {
    table: 'webhook',
    column: 'provider_config',
    dataType: 'json',
    shape: 'webhookConfig',
  },
  mcp_headers: {
    table: 'mcp_servers',
    column: 'headers',
    dataType: 'json',
    shape: 'mcpHeaders',
  },
  workflow_blocks: {
    table: 'workflow_blocks',
    column: 'sub_blocks',
    dataType: 'jsonb',
    shape: 'subBlocks',
    blockTypeColumn: 'type',
  },
  deployment_versions: {
    table: 'workflow_deployment_version',
    column: 'state',
    dataType: 'json',
    shape: 'workflowState',
  },
  checkpoints: {
    table: 'workflow_checkpoints',
    column: 'workflow_state',
    dataType: 'json',
    shape: 'workflowState',
    idType: 'uuid',
  },
  live_paused_executions: {
    table: 'paused_executions',
    column: 'execution_snapshot',
    dataType: 'jsonb',
    shape: 'pausedSnapshot',
    where: "status IN ('paused', 'partially_resumed', 'cancelling')",
  },
  paused_executions: {
    table: 'paused_executions',
    column: 'execution_snapshot',
    dataType: 'jsonb',
    shape: 'pausedSnapshot',
  },
  execution_snapshots: {
    table: 'workflow_execution_snapshots',
    column: 'state_data',
    dataType: 'jsonb',
    shape: 'workflowState',
  },
} as const satisfies Record<string, SealedJsonColumn>

export type WorkflowSecretTarget = keyof typeof WORKFLOW_SECRET_TARGETS
