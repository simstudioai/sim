/**
 * A payer's exact usage cost from the usage cost rollup: the folded days in
 * `usage_log_daily_cost`, plus the change-log rows not folded yet, plus the ledger rows of a
 * reporting window's partial first and last days.
 *
 * Statement triggers on `usage_log` (migration 0530) log every change to attributed cost, by
 * payer, period stamp and bucket, in the writer's own transaction, and the fold moves log rows into
 * the daily table and deletes them in one transaction. A bucket is a UTC day of `created_at`, split
 * where a 7-day week counted from the period start begins inside it (migration 0538), so whole days
 * and whole weeks are both sums of buckets. In any snapshot in which the backfill is complete, a
 * bucket's folded plus unfolded cost equals the sum of its ledger rows, late inserts, top-ups,
 * restamps and deletes included. Two rules keep that exact:
 * - Read every part in ONE statement, so all of them come from one snapshot. Two statements could
 *   straddle a fold and count its rows twice or not at all.
 * - Use the rollup only once `backfill_completed_at` is set: before that, rows written before the
 *   triggers are missing from it. Reads also wait for an operator to set `reads_enabled`, after
 *   `scripts/verify-usage-rollup.ts` finds the rollup equal to the ledger. Sums by week have a
 *   state row of their own, since cost rolled up before 0538 sits in whole-day buckets until a
 *   second backfill pass moves it.
 */

import {
  usageLog,
  usageLogCostChanges,
  usageLogCostRollupState,
  usageLogDailyCost,
} from '@sim/db/schema'
import { and, eq, gte, inArray, lt, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { BillingEntity, UsageQueryPeriod } from '@/lib/billing/core/usage-log'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

/** The state row for sums by period or by day. */
export const USAGE_ROLLUP_STATE_ID = 'usage_log'

/** The state row for sums by week, complete once every bucket is split at its week boundary. */
export const USAGE_ROLLUP_WEEKS_STATE_ID = 'usage_log_weeks'

/**
 * Every state row, in the order their backfills run. Sums by week need both: turning off or
 * re-reconciling the first stops every rollup read.
 */
export const USAGE_ROLLUP_STATE_IDS = [USAGE_ROLLUP_STATE_ID, USAGE_ROLLUP_WEEKS_STATE_ID] as const

export type UsageRollupStateId = (typeof USAGE_ROLLUP_STATE_IDS)[number]

/** One UTC day. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** The rollup's state as reads and the verifier see it. */
export interface UsageRollupState {
  backfillComplete: boolean
  readsEnabled: boolean
}

/**
 * Whether every one of the rollup's state rows named in `ids` is backfilled, and whether every one
 * is enabled, read on `executor`; a missing row is neither. Completion is cleared again by a
 * `TRUNCATE` of `usage_log` or an operator's re-reconcile (see `usageLogCostRollupState`); an
 * operator turns reads off by clearing `reads_enabled`, which no code sets.
 */
export async function readUsageRollupState(
  executor: DbOrTx,
  ids: readonly UsageRollupStateId[]
): Promise<UsageRollupState> {
  const states = await executor
    .select({
      completedAt: usageLogCostRollupState.backfillCompletedAt,
      readsEnabled: usageLogCostRollupState.readsEnabled,
    })
    .from(usageLogCostRollupState)
    .where(inArray(usageLogCostRollupState.id, [...ids]))
  const found = states.length === ids.length
  return {
    backfillComplete: found && states.every((state) => Boolean(state.completedAt)),
    readsEnabled: found && states.every((state) => state.readsEnabled),
  }
}

/**
 * Whether reads that depend on the state rows `ids` use the rollup: each is backfilled and an
 * operator has enabled it. Read on `tx`, so it comes from the same database (primary or replica) as
 * the sum after it.
 */
async function isRollupServing(
  tx: DbTransaction,
  ids: readonly UsageRollupStateId[]
): Promise<boolean> {
  const state = await readUsageRollupState(tx, ids)
  return state.backfillComplete && state.readsEnabled
}

type RollupTable = typeof usageLogCostChanges | typeof usageLogDailyCost

/** Matches a rollup table's rows of one payer. */
const ofEntity = (table: RollupTable, entity: BillingEntity) => [
  eq(table.billingEntityType, entity.type),
  eq(table.billingEntityId, entity.id),
]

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
  if (period.source !== 'reporting') {
    const wholePeriod = (table: RollupTable) =>
      costSum(
        tx,
        table,
        and(
          ...ofEntity(table, entity),
          eq(table.billingPeriodStart, period.start),
          eq(table.billingPeriodEnd, period.end)
        )
      )
    return sql`(${wholePeriod(usageLogDailyCost)} + ${wholePeriod(usageLogCostChanges)})`
  }
  const firstWholeDay = new Date(Math.ceil(period.start.getTime() / DAY_MS) * DAY_MS)
  const wholeDaysEnd = new Date(Math.floor(period.end.getTime() / DAY_MS) * DAY_MS)
  if (firstWholeDay.getTime() >= wholeDaysEnd.getTime()) return null
  const wholeDays = (table: RollupTable) =>
    costSum(
      tx,
      table,
      and(...ofEntity(table, entity), gte(table.day, firstWholeDay), lt(table.day, wholeDaysEnd))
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
  if (!(await isRollupServing(tx, [USAGE_ROLLUP_STATE_ID]))) return null
  const total = rolledUpCostSql(tx, entity, period)
  if (!total) return null
  const rows = await tx.execute<{ cost: string }>(sql`SELECT ${total}::text AS cost`)
  return rows[0]?.cost ?? '0'
}

/** The 7-day windows of a period that starts at `start`, as far as `cap` (exclusive). */
export interface RefreshWeeks {
  start: Date
  cap: Date
}

/** The weeks of a period so far: to its end once that has passed, and to now before then. */
export function refreshWeeks(start: Date, end?: Date | null): RefreshWeeks {
  const now = new Date()
  return { start, cap: end && end < now ? end : now }
}

/**
 * The week, counted from the period start, that `at` falls in. An instant before the start counts
 * in the first week and one from `cap` on in the last, so a row written after its period closed
 * still belongs to a week. A rollup bucket starts in the same week as every row it holds, so this
 * gives the same week for `created_at` and for the bucket's `day`.
 */
export function weekIndexSql(at: AnyPgColumn | SQL, { start, cap }: RefreshWeeks): SQL<number> {
  const startEpoch = start.getTime() / 1000
  const lastEpoch = Math.floor(cap.getTime() / 1000) - 1
  return sql<number>`FLOOR((LEAST(GREATEST(EXTRACT(EPOCH FROM ${at}), ${startEpoch}), ${lastEpoch}) - ${startEpoch}) / 604800)`
}

/**
 * The payer's rolled-up cost stamped with a period starting at `periodStart`, as a derived table of
 * `day`, `period_end` and `cost`: the folded days and the log rows not folded yet.
 */
export function rolledUpPeriodRowsSql(
  tx: DbTransaction,
  entity: BillingEntity,
  periodStart: Date
): SQL {
  const rowsOf = (table: RollupTable) =>
    tx
      .select({
        day: sql`${table.day}`.as('day'),
        periodEnd: sql`${table.billingPeriodEnd}`.as('period_end'),
        cost: sql`${table.cost}`.as('cost'),
      })
      .from(table)
      .where(and(...ofEntity(table, entity), eq(table.billingPeriodStart, periodStart)))
  return sql`(${rowsOf(usageLogDailyCost)} UNION ALL ${rowsOf(usageLogCostChanges)})`
}

/** One week's cost, and the cost of the whole period repeated on every row. */
type RolledUpWeek = { weekTotal: string; periodTotal: string | null }

/**
 * The payer's exact cost per week of the period starting at `weeks.start`, in one statement, or
 * `null` when the rollup does not serve sums by week. Weeks count every row stamped with that start;
 * `periodTotal` counts only those also stamped with `periodEnd`, as the period's own sum does, and
 * is `null` without one.
 */
export async function readRolledUpWeeks(
  tx: DbTransaction,
  entity: BillingEntity,
  weeks: RefreshWeeks,
  periodEnd?: Date
): Promise<RolledUpWeek[] | null> {
  if (!(await isRollupServing(tx, USAGE_ROLLUP_STATE_IDS))) return null
  return tx.execute<RolledUpWeek>(sql`
    SELECT sum(cost)::text AS "weekTotal",
           (sum(sum(cost) FILTER (WHERE period_end = ${periodEnd?.toISOString() ?? null}::timestamp))
             OVER ())::text AS "periodTotal"
    FROM ${rolledUpPeriodRowsSql(tx, entity, weeks.start)} buckets
    GROUP BY ${weekIndexSql(sql`day`, weeks)}`)
}
