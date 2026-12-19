/**
 * Compares the usage cost rollup with the ledger it summarizes, each comparison in one statement
 * so both sides come from one snapshot. {@link verifyUsageRollup} is what an operator runs before
 * enabling reads; {@link checkUsageRollupDrift} is the cron's cheap rotating check afterwards.
 */

import { db } from '@sim/db'
import { usageLogCostRollupState } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq, sql } from 'drizzle-orm'
import type {
  BillingEntity,
  BillingEntityType,
  UsageQueryPeriod,
} from '@/lib/billing/core/usage-log'
import {
  ledgerCostSql,
  rolledUpCostSql,
  USAGE_ROLLUP_STATE_ID,
} from '@/lib/billing/usage-rollup/read'
import { toDecimal } from '@/lib/billing/utils/decimal'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('UsageRollupVerify')

const DAY_MS = 24 * 60 * 60 * 1000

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
  window: 'stripe-period' | 'last-30-days' | 'today'
  start: string
  end: string
  rollup: string
  ledger: string
  matches: boolean
}

/** The rollup's and the ledger's sums for one window, or `null` when the rollup has none. */
async function compareWindow(
  entity: BillingEntity,
  period: UsageQueryPeriod,
  window: RollupComparison['window'],
  timeoutMs = COMPARISON_STATEMENT_TIMEOUT_MS
): Promise<RollupComparison | null> {
  return db.transaction(
    async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${Math.floor(timeoutMs)}ms'`))
      const rollup = rolledUpCostSql(tx, entity, period)
      if (!rollup) return null
      const [row] = await tx.execute<{ rollup: string; ledger: string }>(
        sql`SELECT ${rollup}::text AS rollup, ${ledgerCostSql(tx, entity, period)}::text AS ledger`
      )
      const rollupCost = row?.rollup ?? '0'
      const ledgerCost = row?.ledger ?? '0'
      return {
        entity,
        window,
        start: period.start.toISOString(),
        end: period.end.toISOString(),
        rollup: rollupCost,
        ledger: ledgerCost,
        matches: toDecimal(rollupCost).equals(toDecimal(ledgerCost)),
      }
    },
    { accessMode: 'read only' }
  )
}

interface RollupState {
  backfillComplete: boolean
  readsEnabled: boolean
}

async function readRollupState(executor: DbOrTx = db): Promise<RollupState> {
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

interface UsageRollupVerification extends RollupState {
  comparisons: RollupComparison[]
  mismatches: RollupComparison[]
  /** Why reads must not be enabled yet, or `null` when the run found nothing against it. */
  failure: string | null
}

function verificationFailure(
  state: RollupState,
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
 * being invoiced) and over the last 30 days, whose ragged start reads the partial first day from
 * the ledger. Payers and periods are chosen from the ledger, never from the rollup under test, so
 * a payer or period the rollup lacks entirely is still compared, and differs. Run it once the
 * backfill is complete and before setting `reads_enabled`; enable reads only when `failure` is
 * `null`, and re-reconcile first on a mismatch (see `usageLogCostRollupState`).
 */
export async function verifyUsageRollup(limit: number): Promise<UsageRollupVerification> {
  const state = await readRollupState()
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
    const windows = [
      compareWindow(
        entity,
        { start: new Date(payer.periodStart), end: new Date(payer.periodEnd) },
        'stripe-period'
      ),
    ]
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
 * Each statement, the pick included, is bounded by {@link DRIFT_STATEMENT_TIMEOUT_MS}. Logs a mismatch at error
 * level and returns how many there were. Does nothing until the backfill is complete, since the
 * rollup is not expected to match before then.
 */
export async function checkUsageRollupDrift(count: number): Promise<number> {
  const today = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
  const tomorrow = new Date(today.getTime() + DAY_MS)
  const payers = await db.transaction(
    async (tx): Promise<Array<{ entityType: BillingEntityType; entityId: string }>> => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${DRIFT_STATEMENT_TIMEOUT_MS}ms'`))
      if (!(await readRollupState(tx)).backfillComplete) return []
      return tx.execute<{ entityType: BillingEntityType; entityId: string }>(sql`
        SELECT billing_entity_type AS "entityType", billing_entity_id AS "entityId"
        FROM usage_log_daily_cost
        WHERE day = ${today.toISOString()}::timestamp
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
