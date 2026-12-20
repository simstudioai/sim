/**
 * A payer's exact usage cost from the usage cost rollup: the folded days in
 * `usage_log_daily_cost`, plus the change-log rows not folded yet, plus the ledger rows of a
 * reporting window's partial first and last days.
 *
 * Statement triggers on `usage_log` (migration 0530) log every change to attributed cost, by
 * payer, period stamp and UTC day of `created_at`, in the writer's own transaction, and the fold
 * moves log rows into the daily table and deletes them in one transaction. So in any snapshot in
 * which the backfill is complete, a day's folded plus unfolded cost equals the sum of that day's
 * ledger rows, late inserts, top-ups, restamps and deletes included. Two rules keep that exact:
 * - Read every part in ONE statement, so all of them come from one snapshot. Two statements could
 *   straddle a fold and count its rows twice or not at all.
 * - Use the rollup only once `backfill_completed_at` is set: before that, rows written before the
 *   triggers are missing from it. Reads also wait for an operator to set `reads_enabled`, after
 *   `scripts/verify-usage-rollup.ts` finds the rollup equal to the ledger.
 */

import {
  usageLog,
  usageLogCostChanges,
  usageLogCostRollupState,
  usageLogDailyCost,
} from '@sim/db/schema'
import { and, eq, gte, lt, type SQL, sql } from 'drizzle-orm'
import type { BillingEntity, UsageQueryPeriod } from '@/lib/billing/core/usage-log'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** The rollup's one state row. */
export const USAGE_ROLLUP_STATE_ID = 'usage_log'

/** One UTC day, the rollup's bucket. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** The rollup's state as reads and the verifier see it. */
export interface UsageRollupState {
  backfillComplete: boolean
  readsEnabled: boolean
}

/**
 * Reads the rollup's state row on `executor`. Completion is cleared again by a `TRUNCATE` of
 * `usage_log` or an operator's re-reconcile (see `usageLogCostRollupState`); an operator turns
 * reads off by clearing `reads_enabled`, which no code sets.
 */
export async function readUsageRollupState(executor: DbOrTx): Promise<UsageRollupState> {
  const [state] = await executor
    .select({
      completedAt: usageLogCostRollupState.backfillCompletedAt,
      readsEnabled: usageLogCostRollupState.readsEnabled,
    })
    .from(usageLogCostRollupState)
    .where(eq(usageLogCostRollupState.id, USAGE_ROLLUP_STATE_ID))
  return {
    backfillComplete: Boolean(state?.completedAt),
    readsEnabled: state?.readsEnabled === true,
  }
}

/**
 * Whether reads use the rollup: its backfill is complete and an operator has enabled it. Read on
 * `tx`, so it comes from the same database (primary or replica) as the sum after it.
 */
async function isRollupServing(tx: DbTransaction): Promise<boolean> {
  const state = await readUsageRollupState(tx)
  return state.backfillComplete && state.readsEnabled
}

/** The SUM of one cost table's rows matching `where`, as a scalar subquery. */
function costSum(
  tx: DbTransaction,
  table: typeof usageLog | typeof usageLogCostChanges | typeof usageLogDailyCost,
  where: SQL | undefined
): SQL {
  return sql`(${tx
    .select({ cost: sql`coalesce(sum(${table.cost}), 0)` })
    .from(table)
    .where(where)})`
}

/** The ledger's own sum for the payer's `period`, row by row, as a scalar expression. */
export function ledgerCostSql(
  tx: DbTransaction,
  entity: BillingEntity,
  period: UsageQueryPeriod
): SQL {
  return costSum(
    tx,
    usageLog,
    and(
      eq(usageLog.billingEntityType, entity.type),
      eq(usageLog.billingEntityId, entity.id),
      ...(period.source === 'reporting'
        ? [gte(usageLog.createdAt, period.start), lt(usageLog.createdAt, period.end)]
        : [
            eq(usageLog.billingPeriodStart, period.start),
            eq(usageLog.billingPeriodEnd, period.end),
          ])
    )
  )
}

/**
 * The rollup's sum for the payer's `period`, as a scalar expression, whether or not reads use the
 * rollup yet; `null` when a reporting window holds no whole UTC day, so the ledger sum reads no
 * more rows than the rollup's partial days would. A Stripe period (`source` not `'reporting'`)
 * matches rows by their period stamps, which key the rollup, so it touches no ledger row at all.
 */
export function rolledUpCostSql(
  tx: DbTransaction,
  entity: BillingEntity,
  period: UsageQueryPeriod
): SQL | null {
  const ofEntity = (table: typeof usageLogCostChanges | typeof usageLogDailyCost) => [
    eq(table.billingEntityType, entity.type),
    eq(table.billingEntityId, entity.id),
  ]
  if (period.source !== 'reporting') {
    const wholePeriod = (table: typeof usageLogCostChanges | typeof usageLogDailyCost) =>
      costSum(
        tx,
        table,
        and(
          ...ofEntity(table),
          eq(table.billingPeriodStart, period.start),
          eq(table.billingPeriodEnd, period.end)
        )
      )
    return sql`(${wholePeriod(usageLogDailyCost)} + ${wholePeriod(usageLogCostChanges)})`
  }
  const firstWholeDay = new Date(Math.ceil(period.start.getTime() / DAY_MS) * DAY_MS)
  const wholeDaysEnd = new Date(Math.floor(period.end.getTime() / DAY_MS) * DAY_MS)
  if (firstWholeDay.getTime() >= wholeDaysEnd.getTime()) return null
  const wholeDays = (table: typeof usageLogCostChanges | typeof usageLogDailyCost) =>
    costSum(
      tx,
      table,
      and(...ofEntity(table), gte(table.day, firstWholeDay), lt(table.day, wholeDaysEnd))
    )
  const ledgerBetween = (start: Date, end: Date) =>
    ledgerCostSql(tx, entity, { start, end, source: 'reporting' })
  return sql`(${ledgerBetween(period.start, firstWholeDay)}
    + ${ledgerBetween(wholeDaysEnd, period.end)}
    + ${wholeDays(usageLogDailyCost)}
    + ${wholeDays(usageLogCostChanges)})`
}

/**
 * The payer's exact usage cost in `period` as a numeric string, or `null` when the rollup does
 * not serve it: reads are not on (see {@link isRollupServing}), or {@link rolledUpCostSql} has
 * nothing to add.
 */
export async function readRolledUpUsageCost(
  tx: DbTransaction,
  entity: BillingEntity,
  period: UsageQueryPeriod
): Promise<string | null> {
  if (!(await isRollupServing(tx))) return null
  const total = rolledUpCostSql(tx, entity, period)
  if (!total) return null
  const rows = await tx.execute<{ cost: string }>(sql`SELECT ${total}::text AS cost`)
  return rows[0]?.cost ?? '0'
}
