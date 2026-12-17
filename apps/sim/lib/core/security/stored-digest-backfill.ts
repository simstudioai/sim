import { db } from '@sim/db'
import { webhook } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresCancellationReason, isPostgresBatchTimeout } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { DbOrTx } from '@sim/workflow-persistence/types'
import { and, asc, eq, gt, isNotNull, sql } from 'drizzle-orm'
import { persistedWebhookFingerprint } from '@/lib/webhooks/registration-store'

const logger = createLogger('StoredDigestBackfill', { enabled: true, logLevel: 'INFO' })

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
    if (!isPostgresBatchTimeout(error)) throw error
    return getPostgresCancellationReason(error) ?? 'timeout'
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
}

export interface StoredDigestBackfillResult {
  scanned: number
  /** Rows in the other form that this pass would rewrite (or did). */
  pending: number
  updated: number
  /**
   * Rows matching neither form of their own recomputed digest (a fingerprint over a config that
   * changed since). Left alone; lookups keep matching them the way they did.
   */
  unmatched: number
  lastId: string
  done: boolean
  /** Why a pass stopped early (`deadline`, or the Postgres timeout a write hit). */
  stoppedBy?: string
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
  const result: StoredDigestBackfillResult = {
    scanned: 0,
    pending: 0,
    updated: 0,
    unmatched: 0,
    lastId: afterId,
    done: false,
  }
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
