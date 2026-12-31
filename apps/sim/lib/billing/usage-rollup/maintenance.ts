/**
 * Keeps the usage cost rollup small and complete: folds the change log into
 * `usage_log_daily_cost`, and backfills what the ledger held before the triggers existed.
 *
 * The fold deletes log rows and adds them to their days in one statement, so a reader's one
 * statement sees each change exactly once, on one side or the other. The backfill adds, for each
 * payer and period stamp in key order, the ledger's per-bucket sum minus what the rollup already
 * holds for that key, read in one statement: every change committed in that snapshot is in both the
 * ledger and the rollup, and every later one reaches the rollup through its trigger, so the
 * difference is exactly the rows the triggers never saw. Each key's difference is written with the
 * cursor that passes it; a key passed twice adds nothing the second time, since its difference is
 * then zero. It runs once per state row: the second pass, for sums by week, moves cost rolled up
 * before buckets were split at week starts, and its differences net to zero within each day, so
 * sums by period and by day stay exact while it runs. Both write only by appending to the log or
 * through the single fold, so no ledger writer ever waits on them. Neither ever sets
 * `reads_enabled`: only an operator does.
 */

import { db } from '@sim/db'
import { usageLogCostRollupState } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { eq, type SQL, sql } from 'drizzle-orm'
import type { BillingEntityType } from '@/lib/billing/core/usage-log'
import { USAGE_ROLLUP_STATE_IDS, type UsageRollupStateId } from '@/lib/billing/usage-rollup/read'
import { checkUsageRollupDrift } from '@/lib/billing/usage-rollup/verify'
import { tryAcquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('UsageRollupMaintenance')

/** Log rows one fold statement moves. */
const FOLD_BATCH_SIZE = 5_000

/** Payer-period keys one backfill transaction adds before committing its cursor. */
const BACKFILL_KEYS_PER_TRANSACTION = 50

/** A backfill key slower than this to find and sum is logged with its duration. */
const SLOW_BACKFILL_KEY_MS = 1_000

/** Payers whose day is compared with the ledger on each pass once the backfill is complete. */
const DRIFT_CHECK_PAYERS = 2

/** The change log's size is counted up to this many rows, so a backlog never makes it slow. */
const CHANGE_LOG_COUNT_CAP = 1_000_000

/**
 * Bounds each maintenance statement. A backfill key is one payer's rows for one period, read
 * index-only, so the largest takes seconds.
 */
const MAINTENANCE_STATEMENT_TIMEOUT_MS = 50_000

/**
 * How long past its deadline a pass may still run a statement it started in time. Every statement
 * is cut at that point, so a pass given the cron route's budget ends inside the route's duration.
 */
const PAST_DEADLINE_ALLOWANCE_MS = 15_000

/** One payer-period key, with its timestamps as PostgreSQL prints them so none loses precision. */
type RollupKey = {
  entityType: BillingEntityType
  entityId: string
  periodStart: string
  periodEnd: string
}

interface UsageRollupMaintenanceResult {
  /** Log rows folded into days. */
  folded: number
  /** Payer-period keys the backfill passed. */
  backfilled: number
  /** Whether this pass found every backfill complete, so reads can be verified and enabled. */
  backfillComplete: boolean
  /** Whether the pass stopped at its budget with work left. */
  budgetExhausted: boolean
}

/**
 * Bounds the next statements on `tx` by {@link MAINTENANCE_STATEMENT_TIMEOUT_MS}, or by the time
 * left before `stopAt` when that is shorter. Never 0, which would turn the timeout off.
 */
async function setMaintenanceTimeout(tx: DbTransaction, stopAt: number): Promise<void> {
  const timeoutMs = Math.min(MAINTENANCE_STATEMENT_TIMEOUT_MS, stopAt - Date.now())
  await tx.execute(
    sql.raw(`SET LOCAL statement_timeout = '${Math.max(1, Math.floor(timeoutMs))}ms'`)
  )
}

/**
 * Folds up to one batch of log rows into their days, oldest first. Returns how many it moved, or
 * `null` when another fold holds the lock: two folds upserting the same days in different orders
 * could deadlock, so they take turns.
 */
async function foldUsageCostChanges(stopAt: number): Promise<number | null> {
  return db.transaction(async (tx) => {
    await setMaintenanceTimeout(tx, stopAt)
    if (!(await tryAcquireAdvisoryXactLock(tx, 'usage_rollup_fold', 'usage-log-cost-fold'))) {
      return null
    }
    const rows = await tx.execute<{ moved: number }>(sql`
      WITH picked AS (
        SELECT id FROM usage_log_cost_changes ORDER BY id LIMIT ${FOLD_BATCH_SIZE}
      ), moved AS (
        DELETE FROM usage_log_cost_changes c USING picked WHERE c.id = picked.id
        RETURNING c.billing_entity_type, c.billing_entity_id, c.billing_period_start,
                  c.billing_period_end, c.day, c.cost
      ), folded AS (
        INSERT INTO usage_log_daily_cost AS d
          (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
           day, cost)
        SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
               day, sum(cost)
        FROM moved
        GROUP BY 1, 2, 3, 4, 5
        ON CONFLICT (billing_entity_type, billing_entity_id, billing_period_start,
                     billing_period_end, day)
        DO UPDATE SET cost = d.cost + excluded.cost
      )
      SELECT count(*)::integer AS moved FROM moved`)
    return Number(rows[0]?.moved ?? 0)
  })
}

/** `(type, id, start, end) > cursor` for one key source, or no bound before the first key. */
function afterCursor(cursor: RollupKey | null): SQL {
  if (!cursor) return sql`TRUE`
  return sql`(billing_entity_type, billing_entity_id, billing_period_start, billing_period_end)
    > (${cursor.entityType}::billing_entity_type, ${cursor.entityId},
       ${cursor.periodStart}::timestamp, ${cursor.periodEnd}::timestamp)`
}

/**
 * The first key after `cursor` in the change log. The log is indexed by payer and day, not by
 * period stamp, so this takes the cursor payer's own next period, or the next payer by index and
 * that payer's first period: each sorts only one payer's log rows, never the whole log.
 */
function firstChangeLogKey(cursor: RollupKey | null): SQL {
  const key = sql`billing_entity_type, billing_entity_id, billing_period_start, billing_period_end`
  const firstPeriodOf = (where: SQL) => sql`(
    SELECT ${key} FROM usage_log_cost_changes WHERE ${where}
    ORDER BY billing_period_start, billing_period_end LIMIT 1)`
  const nextPayer = sql`(
    SELECT billing_entity_type, billing_entity_id FROM usage_log_cost_changes
    WHERE ${
      cursor
        ? sql`(billing_entity_type, billing_entity_id)
            > (${cursor.entityType}::billing_entity_type, ${cursor.entityId})`
        : sql`TRUE`
    }
    ORDER BY billing_entity_type, billing_entity_id LIMIT 1)`
  const ofNextPayer = firstPeriodOf(
    sql`(billing_entity_type, billing_entity_id) = (SELECT * FROM ${nextPayer} next_payer)`
  )
  if (!cursor) return ofNextPayer
  const ofCursorPayer =
    firstPeriodOf(sql`billing_entity_type = ${cursor.entityType}::billing_entity_type
    AND billing_entity_id = ${cursor.entityId}
    AND (billing_period_start, billing_period_end)
      > (${cursor.periodStart}::timestamp, ${cursor.periodEnd}::timestamp)`)
  return sql`${ofCursorPayer} UNION ALL ${ofNextPayer}`
}

/**
 * The first key after `cursor` in the ledger, the folded days or the log, read in one statement.
 * A key whose ledger rows are all gone since the triggers were installed still has the negative
 * changes they logged, so every key the backfill owes is found in at least one of the three.
 */
async function nextRollupKey(
  tx: DbTransaction,
  cursor: RollupKey | null
): Promise<RollupKey | null> {
  const after = afterCursor(cursor)
  const first = (from: SQL, where: SQL) => sql`(
    SELECT billing_entity_type, billing_entity_id, billing_period_start, billing_period_end
    FROM ${from} WHERE ${where}
    ORDER BY billing_entity_type, billing_entity_id, billing_period_start, billing_period_end
    LIMIT 1)`
  const rows = await tx.execute<RollupKey>(sql`
    SELECT billing_entity_type AS "entityType", billing_entity_id AS "entityId",
           billing_period_start::text AS "periodStart", billing_period_end::text AS "periodEnd"
    FROM (
      ${first(sql`usage_log`, sql`billing_entity_type IS NOT NULL AND ${after}`)}
      UNION ALL ${first(sql`usage_log_daily_cost`, after)}
      UNION ALL ${firstChangeLogKey(cursor)}
    ) keys
    ORDER BY billing_entity_type, billing_entity_id, billing_period_start, billing_period_end
    LIMIT 1`)
  return rows[0] ?? null
}

/**
 * Appends, per bucket, what the key's ledger rows hold beyond what the rollup already counts for it.
 * One statement, so the ledger, the folded days and the log are read from one snapshot.
 */
async function backfillRollupKey(tx: DbTransaction, key: RollupKey): Promise<void> {
  const ofKey = sql`billing_entity_type = ${key.entityType}::billing_entity_type
    AND billing_entity_id = ${key.entityId}
    AND billing_period_start = ${key.periodStart}::timestamp
    AND billing_period_end = ${key.periodEnd}::timestamp`
  await tx.execute(sql`
    INSERT INTO usage_log_cost_changes
      (billing_entity_type, billing_entity_id, billing_period_start, billing_period_end, day, cost)
    SELECT ${key.entityType}::billing_entity_type, ${key.entityId},
           ${key.periodStart}::timestamp, ${key.periodEnd}::timestamp, day, sum(cost)
    FROM (
      SELECT usage_log_cost_bucket(created_at, billing_period_start) AS day, cost
      FROM usage_log WHERE ${ofKey}
      UNION ALL
      SELECT day, -cost FROM usage_log_daily_cost WHERE ${ofKey}
      UNION ALL
      SELECT day, -cost FROM usage_log_cost_changes WHERE ${ofKey}
    ) difference
    GROUP BY day
    HAVING sum(cost) <> 0`)
}

type BackfillStep =
  | { status: 'busy' }
  | { status: 'complete'; backfilled: number }
  | { status: 'more'; backfilled: number; cursor: RollupKey | null }
  | { status: 'stalled'; backfilled: number; cursor: RollupKey | null }

/**
 * Backfills up to {@link BACKFILL_KEYS_PER_TRANSACTION} keys after the stored cursor and stores the
 * new cursor on the `stateId` row, all in one transaction; with no key left, marks the backfill
 * complete. Each key runs in its own savepoint, so a key that fails (one past its statement
 * timeout) rolls back alone: the keys before it commit with the cursor, and the step is `stalled`
 * at it. The state row is locked without waiting, so a second pass running at once leaves it to the
 * first (`busy`, as is a database whose migration wrote no state row, where reads never use the
 * rollup). Never writes `reads_enabled`.
 */
async function backfillStep(
  stateId: UsageRollupStateId,
  deadline: number,
  stopAt: number
): Promise<BackfillStep> {
  return db.transaction(async (tx) => {
    await setMaintenanceTimeout(tx, stopAt)
    const [state] = await tx
      .select({
        completedAt: usageLogCostRollupState.backfillCompletedAt,
        entityType: usageLogCostRollupState.cursorEntityType,
        entityId: usageLogCostRollupState.cursorEntityId,
        periodStart: sql<string | null>`${usageLogCostRollupState.cursorPeriodStart}::text`,
        periodEnd: sql<string | null>`${usageLogCostRollupState.cursorPeriodEnd}::text`,
      })
      .from(usageLogCostRollupState)
      .where(eq(usageLogCostRollupState.id, stateId))
      .for('update', { skipLocked: true })
    if (!state) return { status: 'busy' }
    if (state.completedAt) return { status: 'complete', backfilled: 0 }

    let cursor: RollupKey | null =
      state.entityType && state.entityId && state.periodStart && state.periodEnd
        ? {
            entityType: state.entityType,
            entityId: state.entityId,
            periodStart: state.periodStart,
            periodEnd: state.periodEnd,
          }
        : null
    let backfilled = 0
    let outcome: 'complete' | 'more' | 'stalled' = 'more'
    while (backfilled < BACKFILL_KEYS_PER_TRANSACTION && Date.now() < deadline) {
      const keyStartedAt = Date.now()
      let key: RollupKey | null = null
      try {
        const after = cursor
        key = await tx.transaction(async (savepoint) => {
          await setMaintenanceTimeout(savepoint, stopAt)
          return nextRollupKey(savepoint, after)
        })
        if (!key) {
          outcome = 'complete'
          break
        }
        const found = key
        await tx.transaction(async (savepoint) => {
          await setMaintenanceTimeout(savepoint, stopAt)
          await backfillRollupKey(savepoint, found)
        })
      } catch (error) {
        logger.error('Usage cost rollup backfill key failed', {
          key,
          after: cursor,
          keysCommitted: backfilled,
          error: getErrorMessage(error),
        })
        outcome = 'stalled'
        break
      }
      const keyMs = Date.now() - keyStartedAt
      if (keyMs >= SLOW_BACKFILL_KEY_MS)
        logger.warn('Slow usage cost rollup backfill key', { key, keyMs })
      cursor = key
      backfilled++
    }

    // This transaction already holds the state row, so writing it cannot wait on another.
    await setMaintenanceTimeout(tx, Number.POSITIVE_INFINITY)
    await tx
      .update(usageLogCostRollupState)
      .set({
        cursorEntityType: cursor?.entityType ?? null,
        cursorEntityId: cursor?.entityId ?? null,
        cursorPeriodStart: cursor ? sql`${cursor.periodStart}::timestamp` : null,
        cursorPeriodEnd: cursor ? sql`${cursor.periodEnd}::timestamp` : null,
        ...(outcome === 'complete' ? { backfillCompletedAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(usageLogCostRollupState.id, stateId))
    if (outcome === 'complete') {
      logger.info('Usage cost rollup backfill complete', { stateId, backfilled })
      return { status: 'complete', backfilled }
    }
    return { status: outcome, backfilled, cursor }
  })
}

/**
 * How many change-log rows wait for the fold, counted up to {@link CHANGE_LOG_COUNT_CAP} within
 * the pass's time left, or `null` when the count did not finish in it. Only the pass log uses it.
 */
async function countPendingChanges(stopAt: number): Promise<number | null> {
  try {
    return await db.transaction(
      async (tx) => {
        await setMaintenanceTimeout(tx, stopAt)
        const [row] = await tx.execute<{ pending: number }>(sql`
          SELECT count(*)::integer AS pending
          FROM (SELECT 1 FROM usage_log_cost_changes LIMIT ${CHANGE_LOG_COUNT_CAP}) pending`)
        return Number(row?.pending ?? 0)
      },
      { accessMode: 'read only' }
    )
  } catch (error) {
    logger.warn('Usage cost rollup change log count failed', { error: getErrorMessage(error) })
    return null
  }
}

/**
 * One maintenance pass within `budgetMs`: folds the log until it is empty, then backfills until
 * both state rows are complete, then compares a few payers' day with the ledger. A fold or backfill
 * transaction started before the deadline runs to its end, with every statement cut
 * {@link PAST_DEADLINE_ALLOWANCE_MS} past it, and one another pass holds is left to it.
 *
 * A backfill key that fails (one past its statement timeout) is logged and rolled back alone: the
 * keys before it commit, and the pass ends there. Reads stay on the ledger meanwhile, since the
 * backfill is not complete, and every pass logs the key again until it is dealt with; a key that
 * failed only for want of time left before the stop is the first of the next pass, with the full
 * timeout.
 */
export async function runUsageRollupMaintenance(
  budgetMs: number
): Promise<UsageRollupMaintenanceResult> {
  const deadline = Date.now() + budgetMs
  const stopAt = deadline + PAST_DEADLINE_ALLOWANCE_MS
  let folded = 0
  let backfilled = 0
  const pendingStates: UsageRollupStateId[] = [...USAGE_ROLLUP_STATE_IDS]
  let cursor: RollupKey | null = null

  while (Date.now() < deadline) {
    const moved = await foldUsageCostChanges(stopAt)
    if (moved === null) break
    folded += moved
    if (moved < FOLD_BATCH_SIZE) break
  }

  while (pendingStates.length > 0 && Date.now() < deadline) {
    const stateId = pendingStates[0]
    let step: BackfillStep
    try {
      step = await backfillStep(stateId, deadline, stopAt)
    } catch (error) {
      logger.error('Usage cost rollup backfill transaction failed', {
        stateId,
        after: cursor,
        error: getErrorMessage(error),
      })
      break
    }
    if (step.status === 'busy') break
    backfilled += step.backfilled
    if (step.status === 'complete') {
      pendingStates.shift()
      cursor = null
      continue
    }
    cursor = step.cursor
    if (step.status === 'stalled') break
  }

  // Within the budget only: its comparisons are bounded, so a pass still ends inside its route. It
  // compares whole days and checks for itself that their backfill is complete.
  if (Date.now() < deadline) {
    try {
      await checkUsageRollupDrift(DRIFT_CHECK_PAYERS)
    } catch (error) {
      logger.warn('Usage cost rollup drift check failed', { error: getErrorMessage(error) })
    }
  }

  const result: UsageRollupMaintenanceResult = {
    folded,
    backfilled,
    backfillComplete: pendingStates.length === 0,
    budgetExhausted: Date.now() >= deadline,
  }
  logger.info('Usage cost rollup pass', {
    ...result,
    cursor,
    pendingChanges: await countPendingChanges(stopAt),
  })
  return result
}
