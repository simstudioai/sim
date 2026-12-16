import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { sleep } from '@sim/utils/helpers'
import type { Sql } from 'postgres'
import { openStoredJsonForShape, sealStoredJson } from './sealed-json'
import { readEncryptionKey } from './sealed-text'
import type { SecretLeafShape } from './secret-leaves'

const logger = createLogger('WorkflowSecretBackfill', { enabled: true, logLevel: 'INFO' })

/** A sealed JSON column a backfill rewrites, and how to read its rows. */
export interface SealedJsonColumn {
  table: string
  column: string
  dataType: 'json' | 'jsonb'
  shape: SecretLeafShape
  /** A column naming each row's block type (`workflow_blocks.type`), so its own secrets seal too. */
  blockTypeColumn?: string
  /** An extra filter on the rows to visit, as raw SQL over the table's own columns. */
  where?: string
}

export interface SealedJsonBackfillOptions {
  mode: 'seal' | 'unseal'
  /**
   * The key id the fleet logs at startup (`Workflow secret sealing`). A pass refuses to start under
   * any other `ENCRYPTION_KEY`. Optional only for a dry run.
   */
  expectedKeyId?: string
  /** Counts the rows that would change without writing any. */
  dryRun?: boolean
  batchSize?: number
  /** Pause after each batch that rewrote rows, which keeps the backfill off the write path's latency. */
  pauseMs?: number
  /** Resume after this row id (the `lastId` a stopped pass returned). */
  afterId?: string
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
}

export interface SealedJsonBackfillResult {
  keyId: string
  scanned: number
  pending: number
  updated: number
  /** Rows left untouched because a value in them is sealed under another key. */
  foreignKey: number
  /** The last row id visited; pass it as `afterId` to resume. */
  lastId: string
  done: boolean
}

interface StoredRow {
  id: string
  stored: string
  block_type: string | null
}

const ENVELOPE_KEY_IDS = /enc:v1:([0-9a-f]{8}):[0-9a-f]{24}:(?:[0-9a-f]{2})*:[0-9a-f]{32}/g

/** Whether `text` holds an envelope sealed under a key other than `keyId`, at any depth. */
function holdsForeignEnvelope(text: string, keyId: string): boolean {
  for (const match of text.matchAll(ENVELOPE_KEY_IDS)) if (match[1] !== keyId) return true
  return false
}

const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`

/**
 * Rewrites one sealed JSON column into the sealed form (`seal`) or back to what its readers see
 * (`unseal`, the rollback). Idempotent and resumable: a row already in the target form is
 * skipped, and a pass stopped by its deadline returns the id to resume after. Each row is rewritten
 * only while its stored JSON is still what this pass read, so a concurrent writer wins. Rows holding
 * a value sealed under another key are skipped and counted rather than failing the pass. Callers
 * set their own lock and statement timeouts per batch, which this applies inside each write.
 */
export async function backfillSealedJsonColumn(
  sql: Sql,
  target: SealedJsonColumn,
  {
    mode,
    expectedKeyId,
    dryRun = false,
    batchSize = 200,
    pauseMs = 100,
    afterId = '',
    deadline,
  }: SealedJsonBackfillOptions
): Promise<SealedJsonBackfillResult> {
  const key = readEncryptionKey()
  const keyId = sealingKeyId(key)
  if ((!dryRun || expectedKeyId !== undefined) && expectedKeyId !== keyId) {
    throw new Error(
      `ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId ?? '(none)'}`
    )
  }
  const table = identifier(target.table)
  const column = identifier(target.column)
  const blockType = target.blockTypeColumn ? identifier(target.blockTypeColumn) : 'NULL::text'
  const filter = target.where ? `AND (${target.where})` : ''
  const result: SealedJsonBackfillResult = {
    keyId,
    scanned: 0,
    pending: 0,
    updated: 0,
    foreignKey: 0,
    lastId: afterId,
    done: false,
  }

  for (;;) {
    const rows = await sql.unsafe<StoredRow[]>(
      `SELECT id, ${column}::text AS stored, ${blockType} AS block_type FROM ${table}
       WHERE id > $1 AND ${column} IS NOT NULL ${filter}
       ORDER BY id LIMIT $2`,
      [result.lastId, batchSize]
    )
    if (rows.length === 0) {
      result.done = true
      break
    }
    result.lastId = rows[rows.length - 1].id
    result.scanned += rows.length

    const changes: { id: string; stored: string; next: string }[] = []
    for (const row of rows) {
      if (holdsForeignEnvelope(row.stored, keyId)) {
        result.foreignKey += 1
        continue
      }
      if (mode === 'unseal' && !row.stored.includes('enc:v1:')) continue
      const value: unknown = JSON.parse(row.stored)
      const next =
        mode === 'seal'
          ? sealStoredJson(value, target.shape, key, row.block_type ?? undefined)
          : openStoredJsonForShape(value, target.shape)
      if (next === value) continue
      changes.push({ id: row.id, stored: row.stored, next: JSON.stringify(next) })
    }
    result.pending += changes.length

    if (changes.length > 0 && !dryRun) {
      const updated = await sql.begin(async (tx) => {
        await tx`SELECT set_config('lock_timeout', '5s', true),
          set_config('statement_timeout', '30s', true)`
        return tx.unsafe<{ id: string }[]>(
          `UPDATE ${table} AS target SET ${column} = change.next::${target.dataType}
           FROM unnest($1::text[], $2::text[], $3::text[]) AS change(id, stored, next)
           WHERE target.id = change.id AND target.${column}::text = change.stored
           RETURNING target.id`,
          [
            changes.map((change) => change.id),
            changes.map((change) => change.stored),
            changes.map((change) => change.next),
          ]
        )
      })
      result.updated += updated.length
    }

    logger.info('Sealed JSON batch processed', {
      table: target.table,
      column: target.column,
      mode,
      dryRun,
      ...result,
    })
    if (pauseMs > 0 && changes.length > 0 && !dryRun) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) break
  }

  return result
}

/**
 * Every sealed JSON column a backfill pass may target, keyed by the name operators pass. Webhook
 * configs are sealed during `migrate`; the rest are large and run as a manual, resumable pass
 * (the `seal-workflow-secrets` task, or `db:seal-workflow-secrets`). Live paused runs come first.
 */
export const WORKFLOW_SECRET_TARGETS = {
  webhook_configs: {
    table: 'webhook',
    column: 'provider_config',
    dataType: 'json',
    shape: 'webhookConfig',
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
  },
  live_paused_executions: {
    table: 'paused_executions',
    column: 'execution_snapshot',
    dataType: 'jsonb',
    shape: 'pausedSnapshot',
    where: "status IN ('paused', 'partially_resumed')",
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

/** The target named `name`, or undefined for any other name. */
export function workflowSecretTarget(name: string): SealedJsonColumn | undefined {
  return Object.hasOwn(WORKFLOW_SECRET_TARGETS, name)
    ? WORKFLOW_SECRET_TARGETS[name as WorkflowSecretTarget]
    : undefined
}
