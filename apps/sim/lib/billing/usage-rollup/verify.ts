/**
 * Compares the usage cost rollup with the ledger it summarizes, each comparison in one statement
 * so both sides come from one snapshot. {@link verifyUsageRollup} is what an operator runs before
 * enabling reads; {@link checkUsageRollupDrift} is the cron's cheap rotating check afterwards.
 */

import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { type SQL, sql } from 'drizzle-orm'
import type {
  BillingEntity,
  BillingEntityType,
  UsageQueryPeriod,
} from '@/lib/billing/core/usage-log'
import {
  DAY_MS,
  ledgerCostSql,
  readUsageRollupState,
  refreshWeeks,
  rolledUpCostSql,
  rolledUpPeriodRowsSql,
  USAGE_ROLLUP_STATE_ID,
  USAGE_ROLLUP_STATE_IDS,
  type UsageRollupState,
  weekIndexSql,
} from '@/lib/billing/usage-rollup/read'
import { toDecimal } from '@/lib/billing/utils/decimal'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('UsageRollupVerify')

/** Bounds each verifier comparison, which sums the payer's ledger rows for the window. */
const COMPARISON_STATEMENT_TIMEOUT_MS = 60_000

/** Bounds each drift comparison, so a pass ends within its cron route's duration. */
const DRIFT_STATEMENT_TIMEOUT_MS = 5_000

/**
 * The `to_char` format that prints a `timestamp` as an ISO-8601 UTC string. Spelled out rather than
 * cast with `::text`, which follows the session's DateStyle: the driver does not pin it, and under
 * some styles JavaScript could not parse the result.
 */
const ISO_TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'

interface RollupComparison {
  entity: BillingEntity
  window: 'stripe-period' | 'stripe-period-weeks' | 'last-30-days' | 'today'
  start: string
  end: string
  rollup: string
  ledger: string
  matches: boolean
}

/**
 * Compares the two sides of one window in one bounded read-only statement. `sides` returns the
 * rollup's and the ledger's expression, or `null` when the rollup has nothing to compare.
 */
async function compareSides(
  window: Pick<RollupComparison, 'entity' | 'window'> & { period: UsageQueryPeriod },
  sides: (tx: DbTransaction) => { rollup: SQL; ledger: SQL } | null,
  matches: (rollup: string, ledger: string) => boolean,
  timeoutMs = COMPARISON_STATEMENT_TIMEOUT_MS
): Promise<RollupComparison | null> {
  return db.transaction(
    async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${Math.floor(timeoutMs)}ms'`))
      const compared = sides(tx)
      if (!compared) return null
      const [row] = await tx.execute<{ rollup: string; ledger: string }>(
        sql`SELECT ${compared.rollup}::text AS rollup, ${compared.ledger}::text AS ledger`
      )
      if (!row) throw new Error('A rollup comparison returned no row')
      return {
        entity: window.entity,
        window: window.window,
        start: window.period.start.toISOString(),
        end: window.period.end.toISOString(),
        ...row,
        matches: matches(row.rollup, row.ledger),
      }
    },
    { accessMode: 'read only' }
  )
}

/** The rollup's and the ledger's sums for one window, or `null` when the rollup has none. */
function compareWindow(
  entity: BillingEntity,
  period: UsageQueryPeriod,
  window: RollupComparison['window'],
  timeoutMs?: number
): Promise<RollupComparison | null> {
  return compareSides(
    { entity, period, window },
    (tx) => {
      const rollup = rolledUpCostSql(tx, entity, period)
      return rollup && { rollup, ledger: ledgerCostSql(tx, entity, period) }
    },
    (rollup, ledger) => toDecimal(rollup).equals(toDecimal(ledger)),
    timeoutMs
  )
}

/**
 * The rollup's and the ledger's sums for each week of one Stripe period, as `week:cost` lists that
 * leave out weeks summing to zero, which a side may hold no row for.
 */
function compareWeeks(
  entity: BillingEntity,
  period: UsageQueryPeriod
): Promise<RollupComparison | null> {
  const weeks = refreshWeeks(period.start, period.end)
  const weekList = (rows: SQL, at: SQL) => sql`(
    SELECT coalesce(string_agg(week || ':' || trim_scale(cost), ',' ORDER BY week), '')
    FROM (
      SELECT ${weekIndexSql(at, weeks)} AS week, sum(cost) AS cost
      FROM ${rows} source
      GROUP BY 1
      HAVING sum(cost) <> 0
    ) weekly)`
  return compareSides(
    { entity, period, window: 'stripe-period-weeks' },
    (tx) => ({
      rollup: weekList(rolledUpPeriodRowsSql(tx, entity, period.start), sql`day`),
      ledger: weekList(
        sql`(
          SELECT created_at, cost FROM usage_log
          WHERE billing_entity_type = ${entity.type} AND billing_entity_id = ${entity.id}
            AND billing_period_start = ${period.start.toISOString()}::timestamp)`,
        sql`created_at`
      ),
    }),
    (rollup, ledger) => rollup === ledger
  )
}

interface UsageRollupVerification extends UsageRollupState {
  comparisons: RollupComparison[]
  mismatches: RollupComparison[]
  /** Why reads must not be enabled yet, or `null` when the run found nothing against it. */
  failure: string | null
}

function verificationFailure(
  state: UsageRollupState,
  comparisons: RollupComparison[],
  mismatches: RollupComparison[]
): string | null {
  if (!state.backfillComplete) return 'The backfill is not complete'
  if (comparisons.length === 0) return 'Nothing was compared: no payer has usage in 30 days'
  if (mismatches.length > 0) return `${mismatches.length} window(s) differ from the ledger`
  return null
}

/**
 * Compares the rollup with the ledger for the `limit` payers with the most usage in the last 30
 * days, over each one's two latest Stripe periods (the current one, and the one just closed and
 * being invoiced), in total and week by week, and over the last 30 days, whose ragged start reads
 * the partial first day from the ledger. Payers and periods are chosen from the ledger, never from
 * the rollup under test, so a payer or period the rollup lacks entirely is still compared, and
 * differs. Run it once the backfill is complete and before setting `reads_enabled`; enable reads
 * only when `failure` is `null`, and re-reconcile first on a mismatch (see
 * `usageLogCostRollupState`).
 */
export async function verifyUsageRollup(limit: number): Promise<UsageRollupVerification> {
  const state = await readUsageRollupState(db, USAGE_ROLLUP_STATE_IDS)
  const now = new Date()
  const since = new Date(now.getTime() - 30 * DAY_MS)
  const payers = await db.execute<{
    entityType: BillingEntityType
    entityId: string
    periodStart: string
    periodEnd: string
  }>(sql`
    WITH top AS (
      SELECT billing_entity_type, billing_entity_id, sum(cost) AS cost
      FROM usage_log
      WHERE billing_entity_type IS NOT NULL AND created_at >= ${since.toISOString()}::timestamp
      GROUP BY 1, 2
      ORDER BY 3 DESC
      LIMIT ${limit}
    )
    SELECT top.billing_entity_type AS "entityType", top.billing_entity_id AS "entityId",
           to_char(latest.billing_period_start, ${ISO_TIMESTAMP_FORMAT}) AS "periodStart",
           to_char(latest.billing_period_end, ${ISO_TIMESTAMP_FORMAT}) AS "periodEnd"
    FROM top
    CROSS JOIN LATERAL (
      SELECT DISTINCT billing_period_start, billing_period_end FROM usage_log l
      WHERE l.billing_entity_type = top.billing_entity_type
        AND l.billing_entity_id = top.billing_entity_id
      ORDER BY billing_period_start DESC, billing_period_end DESC
      LIMIT 2
    ) latest
    ORDER BY top.cost DESC`)

  const comparisons: RollupComparison[] = []
  const compared = new Set<string>()
  for (const payer of payers) {
    const entity: BillingEntity = { type: payer.entityType, id: payer.entityId }
    const period = { start: new Date(payer.periodStart), end: new Date(payer.periodEnd) }
    const windows = [compareWindow(entity, period, 'stripe-period'), compareWeeks(entity, period)]
    const payerKey = `${payer.entityType}:${payer.entityId}`
    if (!compared.has(payerKey)) {
      compared.add(payerKey)
      windows.push(
        compareWindow(entity, { start: since, end: now, source: 'reporting' }, 'last-30-days')
      )
    }
    for (const comparison of await Promise.all(windows)) {
      if (comparison) comparisons.push(comparison)
    }
  }
  const mismatches = comparisons.filter((comparison) => !comparison.matches)
  return {
    ...state,
    comparisons,
    mismatches,
    failure: verificationFailure(state, comparisons, mismatches),
  }
}

/**
 * Compares today's rollup with today's ledger rows for `count` payers with usage today, picked at
 * random so successive passes cover different ones; a payer's day is at most one day of its rows.
 * Each statement, the pick included, is bounded by {@link DRIFT_STATEMENT_TIMEOUT_MS}. Logs a
 * mismatch at error level and returns how many there were. Does nothing until the backfill is
 * complete, since the rollup is not expected to match before then.
 */
export async function checkUsageRollupDrift(count: number): Promise<number> {
  const today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
  const tomorrow = new Date(today.getTime() + DAY_MS)
  const payers = await db.transaction(
    async (tx): Promise<Array<{ entityType: BillingEntityType; entityId: string }>> => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${DRIFT_STATEMENT_TIMEOUT_MS}ms'`))
      if (!(await readUsageRollupState(tx, [USAGE_ROLLUP_STATE_ID])).backfillComplete) return []
      return tx.execute<{ entityType: BillingEntityType; entityId: string }>(sql`
        SELECT billing_entity_type AS "entityType", billing_entity_id AS "entityId"
        FROM usage_log_daily_cost
        WHERE day >= ${today.toISOString()}::timestamp AND day < ${tomorrow.toISOString()}::timestamp
        GROUP BY 1, 2
        ORDER BY random()
        LIMIT ${count}`)
    },
    { accessMode: 'read only' }
  )
  let mismatches = 0
  for (const payer of payers) {
    const comparison = await compareWindow(
      { type: payer.entityType, id: payer.entityId },
      { start: today, end: tomorrow, source: 'reporting' },
      'today',
      DRIFT_STATEMENT_TIMEOUT_MS
    )
    if (comparison && !comparison.matches) {
      mismatches++
      logger.error('Usage cost rollup differs from the ledger', { ...comparison })
    }
  }
  return mismatches
}
