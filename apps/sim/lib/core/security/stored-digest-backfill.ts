import { db } from '@sim/db'
import { webhook, workflowExecutionSnapshots } from '@sim/db/schema'
import { takeWithinBytes } from '@sim/db/sealed-json-backfill'
import { createLogger } from '@sim/logger'
import { getPostgresCancellationReason, getPostgresErrorCode } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { DbOrTx } from '@sim/workflow-persistence/types'
import { and, asc, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import type { WorkflowState } from '@/lib/logs/types'
import { persistedWebhookFingerprint } from '@/lib/webhooks/registration-store'

const logger = createLogger('StoredDigestBackfill', { enabled: true, logLevel: 'INFO' })

const UNIQUE_VIOLATION = '23505'
/** Stored (compressed) bytes one snapshot batch reads by default; a larger row is read alone. */
const SNAPSHOT_BATCH_BYTES = 8 * 1024 * 1024
const WRITE_TIMEOUTS = new Set(['lock_timeout', 'statement_timeout'])

/**
 * Runs one row's rewrite under local lock and statement timeouts, so a row another transaction
 * holds cannot stall the pass past its budget. Returns the Postgres timeout it hit, if any.
 */
async function boundedWrite(write: (tx: DbOrTx) => Promise<unknown>): Promise<string | null> {
  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', '5s', true), set_config('statement_timeout', '30s', true)`
      )
      await write(tx)
    })
    return null
  } catch (error) {
    const reason = getPostgresCancellationReason(error)
    if (reason && WRITE_TIMEOUTS.has(reason)) return reason
    throw error
  }
}

export interface StoredDigestBackfillOptions {
  dryRun?: boolean
  batchSize?: number
  pauseMs?: number
  /** Resume after this row id (the `lastId` a stopped pass returned). */
  afterId?: string
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
  /** Most stored (compressed) bytes one snapshot batch reads; a larger row is read alone. */
  maxBatchBytes?: number
}

export interface StoredDigestBackfillResult {
  scanned: number
  /** Rows in the other form that this pass would rewrite (or did). */
  pending: number
  updated: number
  /**
   * Rows matching neither form of their own recomputed digest (a fingerprint over a config that
   * changed since, a snapshot normalized by an older release). Left alone; lookups keep matching
   * them the way they did.
   */
  unmatched: number
  /** Snapshots whose current-form hash another row of the workflow already holds. */
  duplicate: number
  lastId: string
  done: boolean
  /** Why a pass stopped early (`deadline`, or the Postgres timeout a write hit). */
  stoppedBy?: string
}

function emptyResult(afterId: string): StoredDigestBackfillResult {
  return {
    scanned: 0,
    pending: 0,
    updated: 0,
    unmatched: 0,
    duplicate: 0,
    lastId: afterId,
    done: false,
  }
}

/**
 * Rewrites each stored webhook registration fingerprint into the form this process writes
 * (`storedDigest`: keyed while workflow secrets are sealed, unkeyed otherwise). A fingerprint is
 * rewritten only when it equals the other form of the digest recomputed from the row, so the new
 * value names exactly the registration the old one did and the next deploy reuses the row instead
 * of re-registering it; a row whose fingerprint changed meanwhile is left as it is.
 */
export async function convertWebhookFingerprints({
  dryRun = false,
  batchSize = 200,
  pauseMs = 50,
  afterId = '',
  deadline,
}: StoredDigestBackfillOptions = {}): Promise<StoredDigestBackfillResult> {
  const result = emptyResult(afterId)
  for (;;) {
    const rows = await db
      .select()
      .from(webhook)
      .where(and(gt(webhook.id, result.lastId), isNotNull(webhook.configFingerprint)))
      .orderBy(asc(webhook.id))
      .limit(batchSize)
    if (rows.length === 0) {
      result.done = true
      break
    }
    const batchStart = result.lastId
    result.lastId = rows[rows.length - 1].id
    result.scanned += rows.length

    let changed = false
    for (const row of rows) {
      if (!row.provider) {
        result.unmatched += 1
        continue
      }
      const digest = persistedWebhookFingerprint(row)
      if (row.configFingerprint === digest.value) continue
      if (!digest.alternate || row.configFingerprint !== digest.alternate) {
        result.unmatched += 1
        continue
      }
      const [twin] = await db
        .select({ id: workflowExecutionSnapshots.id })
        .from(workflowExecutionSnapshots)
        .where(
          and(
            eq(workflowExecutionSnapshots.workflowId, row.workflowId),
            eq(workflowExecutionSnapshots.stateHash, digest.value)
          )
        )
        .limit(1)
      if (twin) {
        result.duplicate += 1
        continue
      }
      result.pending += 1
      if (dryRun) continue
      const alternate = digest.alternate
      const stopped = await boundedWrite(async (tx) => {
        const updated = await tx
          .update(webhook)
          .set({ configFingerprint: digest.value })
          .where(and(eq(webhook.id, row.id), eq(webhook.configFingerprint, alternate)))
          .returning({ id: webhook.id })
        result.updated += updated.length
      })
      if (stopped) {
        result.stoppedBy = stopped
        result.lastId = batchStart
        return result
      }
      changed = true
    }

    logger.info('Webhook fingerprint batch processed', { dryRun, ...result })
    if (pauseMs > 0 && changed) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) {
      result.stoppedBy = 'deadline'
      break
    }
  }
  return result
}

/**
 * Rewrites each execution snapshot's `state_hash` into the form this process writes, under the same
 * rule as {@link convertWebhookFingerprints}. A snapshot whose current-form hash another row of the
 * same workflow already holds is left as it is (both hold the same state, and lookups match either).
 */
export async function convertSnapshotStateHashes({
  dryRun = false,
  batchSize = 100,
  pauseMs = 50,
  afterId = '',
  deadline,
  maxBatchBytes = SNAPSHOT_BATCH_BYTES,
}: StoredDigestBackfillOptions = {}): Promise<StoredDigestBackfillResult> {
  const result = emptyResult(afterId)
  for (;;) {
    const sizes = await db
      .select({
        id: workflowExecutionSnapshots.id,
        // sealed-json-sql: a byte count of the stored form, never its values
        size: sql<number>`pg_column_size(${workflowExecutionSnapshots.stateData})`.mapWith(Number),
      })
      .from(workflowExecutionSnapshots)
      .where(gt(workflowExecutionSnapshots.id, result.lastId))
      .orderBy(asc(workflowExecutionSnapshots.id))
      .limit(batchSize)
    if (sizes.length === 0) {
      result.done = true
      break
    }
    const ids = takeWithinBytes(sizes, maxBatchBytes)
    const rows = await db
      .select({
        id: workflowExecutionSnapshots.id,
        workflowId: workflowExecutionSnapshots.workflowId,
        stateHash: workflowExecutionSnapshots.stateHash,
        stateData: workflowExecutionSnapshots.stateData,
      })
      .from(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.id, ids))
      .orderBy(asc(workflowExecutionSnapshots.id))
    const batchStart = result.lastId
    result.lastId = ids[ids.length - 1]
    result.scanned += ids.length

    let changed = false
    for (const row of rows) {
      const digest = snapshotService.computeStateDigest(row.stateData as WorkflowState)
      if (row.stateHash === digest.value) continue
      if (!digest.alternate || row.stateHash !== digest.alternate) {
        result.unmatched += 1
        continue
      }
      const [twin] = await db
        .select({ id: workflowExecutionSnapshots.id })
        .from(workflowExecutionSnapshots)
        .where(
          and(
            eq(workflowExecutionSnapshots.workflowId, row.workflowId),
            eq(workflowExecutionSnapshots.stateHash, digest.value)
          )
        )
        .limit(1)
      if (twin) {
        result.duplicate += 1
        continue
      }
      result.pending += 1
      if (dryRun) continue
      const alternate = digest.alternate
      let stopped: string | null
      try {
        stopped = await boundedWrite(async (tx) => {
          const updated = await tx
            .update(workflowExecutionSnapshots)
            .set({ stateHash: digest.value })
            .where(
              and(
                eq(workflowExecutionSnapshots.id, row.id),
                eq(workflowExecutionSnapshots.stateHash, alternate)
              )
            )
            .returning({ id: workflowExecutionSnapshots.id })
          result.updated += updated.length
        })
      } catch (error) {
        if (getPostgresErrorCode(error) !== UNIQUE_VIOLATION) throw error
        result.pending -= 1
        result.duplicate += 1
        continue
      }
      if (stopped) {
        result.stoppedBy = stopped
        result.lastId = batchStart
        return result
      }
      changed = true
    }

    logger.info('Snapshot hash batch processed', { dryRun, ...result })
    if (pauseMs > 0 && changed) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) {
      result.stoppedBy = 'deadline'
      break
    }
  }
  return result
}
