import { db } from '@sim/db'
import { webhook, workflowExecutionSnapshots } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { and, asc, eq, gt, isNotNull } from 'drizzle-orm'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import type { WorkflowState } from '@/lib/logs/types'
import { persistedWebhookFingerprint } from '@/lib/webhooks/registration-store'

const logger = createLogger('StoredDigestBackfill', { enabled: true, logLevel: 'INFO' })

const UNIQUE_VIOLATION = '23505'

export interface StoredDigestBackfillOptions {
  dryRun?: boolean
  batchSize?: number
  pauseMs?: number
  /** Resume after this row id (the `lastId` a stopped pass returned). */
  afterId?: string
  /** Stop, returning `done: false`, once a batch ends past this time (epoch ms). */
  deadline?: number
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
      result.pending += 1
      if (dryRun) continue
      const updated = await db
        .update(webhook)
        .set({ configFingerprint: digest.value })
        .where(and(eq(webhook.id, row.id), eq(webhook.configFingerprint, digest.alternate)))
        .returning({ id: webhook.id })
      result.updated += updated.length
      changed = true
    }

    logger.info('Webhook fingerprint batch processed', { dryRun, ...result })
    if (pauseMs > 0 && changed) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) break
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
}: StoredDigestBackfillOptions = {}): Promise<StoredDigestBackfillResult> {
  const result = emptyResult(afterId)
  for (;;) {
    const rows = await db
      .select({
        id: workflowExecutionSnapshots.id,
        workflowId: workflowExecutionSnapshots.workflowId,
        stateHash: workflowExecutionSnapshots.stateHash,
        stateData: workflowExecutionSnapshots.stateData,
      })
      .from(workflowExecutionSnapshots)
      .where(gt(workflowExecutionSnapshots.id, result.lastId))
      .orderBy(asc(workflowExecutionSnapshots.id))
      .limit(batchSize)
    if (rows.length === 0) {
      result.done = true
      break
    }
    result.lastId = rows[rows.length - 1].id
    result.scanned += rows.length

    let changed = false
    for (const row of rows) {
      const digest = snapshotService.computeStateDigest(row.stateData as WorkflowState)
      if (row.stateHash === digest.value) continue
      if (!digest.alternate || row.stateHash !== digest.alternate) {
        result.unmatched += 1
        continue
      }
      result.pending += 1
      if (dryRun) continue
      try {
        const updated = await db
          .update(workflowExecutionSnapshots)
          .set({ stateHash: digest.value })
          .where(
            and(
              eq(workflowExecutionSnapshots.id, row.id),
              eq(workflowExecutionSnapshots.stateHash, digest.alternate)
            )
          )
          .returning({ id: workflowExecutionSnapshots.id })
        result.updated += updated.length
        changed = true
      } catch (error) {
        if (getPostgresErrorCode(error) !== UNIQUE_VIOLATION) throw error
        result.duplicate += 1
      }
    }

    logger.info('Snapshot hash batch processed', { dryRun, ...result })
    if (pauseMs > 0 && changed) await sleep(pauseMs)
    if (deadline !== undefined && Date.now() >= deadline) break
  }
  return result
}
