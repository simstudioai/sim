import {
  ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
  mapOwnerClaim,
  type OfferStatus,
  type OwnerClaimEvent,
  readOwnerClaims,
  withBudget,
  writeOwnerClaimOffers,
} from '@sim/db/legacy-owner-claim-offers'
import type { ScriptMigration } from '@sim/db/script-migrations/types'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { Sql, TransactionSql } from 'postgres'

const logger = createLogger('IssuedSubscriptionOfferBackfill', { enabled: true, logLevel: 'INFO' })

export const OWNER_CLAIM_BACKFILL_BATCH_SIZE = 100
const VERIFY_BATCH_SIZE = 1_000
const HEARTBEAT_MS = 10_000

export interface OwnerClaimBackfillResult {
  scanned: number
  inserted: number
  updated: number
  /** Each claim's state in the previous release's payload, not what its offer row now holds. */
  bySourceStatus: Record<OfferStatus, number>
}

export interface OwnerClaimBackfillOptions {
  batchSize?: number
  now?: Date
  /** Budget for each read, write and verification statement. */
  statementTimeoutMs?: number
  lockTimeoutMs?: number
  /**
   * Verifies only the claims that existed a minute before the copy started. The migration runs
   * while the previous release still serves and can create a claim after the copy passed its
   * place, or be mid-write on one as it starts; the catch-up pass after that release drains
   * verifies every claim.
   */
  verifyOnlyClaimsBeforeStart?: boolean
}

/** A batch the database refused, with what an operator needs to find the claim and rerun. */
export class OwnerClaimBackfillBatchError extends Error {
  constructor(
    batch: { firstId: string; lastId: string; rows: number },
    committedCursor: { createdAt: string; id: string } | null,
    cause: unknown
  ) {
    const database = cause as { code?: string; constraint_name?: string; message?: string }
    const detail = [
      database.code && `SQLSTATE ${database.code}`,
      database.constraint_name && `constraint ${database.constraint_name}`,
    ].filter(Boolean)
    super(
      `Owner claim backfill batch of ${batch.rows} (claims ${batch.firstId} to ${batch.lastId}) failed after cursor ${
        committedCursor ? `${committedCursor.createdAt}/${committedCursor.id}` : 'start'
      }: ${database.message ?? String(cause)}${detail.length > 0 ? ` (${detail.join(', ')})` : ''}`,
      { cause }
    )
    this.name = 'OwnerClaimBackfillBatchError'
  }
}

/**
 * Copies every Enterprise owner claim from its outbox event into `issued_subscription_offer` as a
 * paid Enterprise offer with the claim id as its id. Reads through the (event type, created) index
 * in bounded batches, each committed on its own with the keyset cursor logged, so a rerun or a
 * resumed run only repeats cheap no-op writes; every statement runs under a statement and lock
 * budget. A copied row is brought up to date with a revoke, accept or expiry the previous release
 * recorded since (see `writeOwnerClaimOffers`). An organization or owner deleted since the claim
 * was accepted is stored as null, as its foreign key would leave it.
 */
export async function backfillIssuedSubscriptionOffers(
  sql: Sql,
  {
    batchSize = OWNER_CLAIM_BACKFILL_BATCH_SIZE,
    now = new Date(),
    statementTimeoutMs = 30_000,
    lockTimeoutMs = 5_000,
    verifyOnlyClaimsBeforeStart = false,
  }: OwnerClaimBackfillOptions = {}
): Promise<OwnerClaimBackfillResult> {
  const budget = { statementTimeoutMs, lockTimeoutMs }
  const startedAtSnapshot = verifyOnlyClaimsBeforeStart
    ? await withBudget(sql, budget, async (tx) => {
        // A minute back, so a claim the old release was still writing as the copy started is left
        // to the catch-up pass rather than failing this one.
        const [row] = await tx<
          { now: string }[]
        >`SELECT (now() - interval '1 minute')::timestamp::text AS now`
        return row.now
      })
    : null
  const result: OwnerClaimBackfillResult = {
    scanned: 0,
    inserted: 0,
    updated: 0,
    bySourceStatus: { open: 0, claimed: 0, revoked: 0, expired: 0 },
  }
  const startedAt = Date.now()
  let cursor: { createdAt: string; id: string } | null = null
  logger.info('Owner claim backfill phase started', { phase: 'backfill', batchSize, ...budget })
  const heartbeat = setInterval(() => {
    logger.info('Owner claim backfill still running', {
      phase: 'backfill',
      elapsedMs: Date.now() - startedAt,
      cursor,
      ...result,
    })
  }, HEARTBEAT_MS)
  try {
    for (;;) {
      const batchStartedAt = Date.now()
      const after: { createdAt: string; id: string } | null = cursor
      const events: OwnerClaimEvent[] = await withBudget(sql, budget, (tx) =>
        readOwnerClaims(tx, after, batchSize)
      )
      if (events.length === 0) break
      const rows = events.map((event) => mapOwnerClaim(event, now))
      const written = await withBudget(sql, budget, (tx) => writeOwnerClaimOffers(tx, rows)).catch(
        (error: unknown) => {
          throw new OwnerClaimBackfillBatchError(
            { firstId: events[0].id, lastId: events[events.length - 1].id, rows: events.length },
            after,
            error
          )
        }
      )
      const last = events[events.length - 1]
      cursor = { createdAt: last.created_at, id: last.id }
      result.scanned += events.length
      for (const row of rows) result.bySourceStatus[row.status] += 1
      const inserted = written.filter((row) => row.inserted).length
      result.inserted += inserted
      result.updated += written.length - inserted
      logger.info('Owner claim backfill batch committed', {
        phase: 'backfill',
        batchMs: Date.now() - batchStartedAt,
        cursor,
        batchRows: events.length,
        batchInserted: inserted,
        batchUpdated: written.length - inserted,
        ...result,
      })
    }
  } catch (error) {
    logger.error('Owner claim backfill phase failed', {
      phase: 'backfill',
      elapsedMs: Date.now() - startedAt,
      committedCursor: cursor,
      ...result,
      error: getErrorMessage(error),
    })
    throw error
  } finally {
    clearInterval(heartbeat)
  }
  logger.info('Owner claim backfill phase completed', {
    phase: 'backfill',
    elapsedMs: Date.now() - startedAt,
    ...result,
  })
  await verifyIssuedSubscriptionOffers(sql, budget, startedAtSnapshot)
  return result
}

/**
 * Fails when any owner claim has no offer row with its id. Walks the claims in keyset batches
 * through the (event type, created) index, probing the offer primary key for each, every batch
 * under the budget. Statuses are not compared, since an offer may have moved on through the offer
 * path since its claim was copied; coverage holds as of each batch, so the catch-up pass after the
 * previous release drains is what proves it for claims that release created.
 *
 * @param createdAtOrBefore - Checks only claims created by this database timestamp; null checks all.
 */
export async function verifyIssuedSubscriptionOffers(
  sql: Sql,
  budget: { statementTimeoutMs: number; lockTimeoutMs: number } = {
    statementTimeoutMs: 30_000,
    lockTimeoutMs: 5_000,
  },
  createdAtOrBefore: string | null = null
): Promise<void> {
  const startedAt = Date.now()
  let checked = 0
  const missing: string[] = []
  logger.info('Owner claim backfill phase started', { phase: 'validation' })
  const heartbeat = setInterval(() => {
    logger.info('Owner claim backfill still running', {
      phase: 'validation',
      elapsedMs: Date.now() - startedAt,
      checked,
      missing: missing.length,
    })
  }, HEARTBEAT_MS)
  try {
    let cursor: { createdAt: string; id: string } | null = null
    for (;;) {
      const after: { createdAt: string; id: string } | null = cursor
      const batch = await withBudget(sql, budget, async (tx) => {
        const claims = await readOwnerClaimIds(tx, after, createdAtOrBefore)
        if (claims.length === 0) return { claims, absent: [] as string[] }
        const present = await tx<{ id: string }[]>`
          SELECT id FROM issued_subscription_offer WHERE id = ANY(${claims.map((c) => c.id)}::text[])
        `
        const found = new Set(present.map((row) => row.id))
        return { claims, absent: claims.filter((c) => !found.has(c.id)).map((c) => c.id) }
      })
      if (batch.claims.length === 0) break
      checked += batch.claims.length
      missing.push(...batch.absent)
      const last = batch.claims[batch.claims.length - 1]
      cursor = { createdAt: last.created_at, id: last.id }
    }
    if (missing.length > 0) {
      throw new Error(
        `${missing.length} owner claims have no offer row after the backfill; rerun it. First: ${missing.slice(0, 10).join(', ')}`
      )
    }
  } catch (error) {
    logger.error('Owner claim backfill phase failed', {
      phase: 'validation',
      elapsedMs: Date.now() - startedAt,
      checked,
      error: getErrorMessage(error),
    })
    throw error
  } finally {
    clearInterval(heartbeat)
  }
  logger.info('Owner claim backfill phase completed', {
    phase: 'validation',
    elapsedMs: Date.now() - startedAt,
    checked,
  })
}

function readOwnerClaimIds(
  tx: TransactionSql,
  cursor: { createdAt: string; id: string } | null,
  createdAtOrBefore: string | null
) {
  return cursor
    ? tx<{ id: string; created_at: string }[]>`
        SELECT e.id, e.created_at::text AS created_at FROM outbox_event e
        WHERE e.event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
          AND (${createdAtOrBefore}::text IS NULL OR e.created_at <= ${createdAtOrBefore}::text::timestamp)
          AND e.created_at >= ${cursor.createdAt}::text::timestamp
          AND (e.created_at, e.id) > (${cursor.createdAt}::text::timestamp, ${cursor.id})
        ORDER BY e.created_at, e.id LIMIT ${VERIFY_BATCH_SIZE}
      `
    : tx<{ id: string; created_at: string }[]>`
        SELECT e.id, e.created_at::text AS created_at FROM outbox_event e
        WHERE e.event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
          AND (${createdAtOrBefore}::text IS NULL OR e.created_at <= ${createdAtOrBefore}::text::timestamp)
        ORDER BY e.created_at, e.id LIMIT ${VERIFY_BATCH_SIZE}
      `
}

/**
 * Copies the Enterprise owner claims into `issued_subscription_offer` when this release migrates.
 * The old release can still create or accept a claim until its containers drain, so the same pass
 * runs once more after that with `bun run db:backfill-issued-subscription-offers`.
 */
export const backfillIssuedSubscriptionOffersMigration: ScriptMigration = {
  name: '0038_backfill_issued_subscription_offers',
  async up(sql) {
    await backfillIssuedSubscriptionOffers(sql, { verifyOnlyClaimsBeforeStart: true })
  },
}
