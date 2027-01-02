import { createHash } from 'node:crypto'
import { db, dbFor, dbReplica } from '@sim/db'
import {
  subscription as subscriptionTable,
  usageLog,
  workflow,
  workspaceUsageBudget,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toNumberOrNull } from '@sim/utils/coerce'
import { getPostgresErrorCode, toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { toRecordOrNull } from '@sim/utils/object'
import { and, desc, eq, gte, inArray, lt, lte, notInArray, sql } from 'drizzle-orm'
import {
  type CursorKey,
  keysetAfter,
  keysetColumns,
  keysetPage,
  listOrderBy,
  type ListSortOrder,
  preciseTimestampKey,
  preciseTimestampText,
  resumeKeyset,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { budgetAppliesTo } from '@/lib/billing/core/budget-rule'
import {
  isLedgerReadOverBudget,
  readLedgerBounded,
  WORKFLOW_RUN_COUNT_BUDGET_MS,
} from '@/lib/billing/core/ledger-read'
import { getHighestPrioritySubscription } from '@/lib/billing/core/plan'
import {
  resolveSubscriptionUsagePeriod,
  type UsagePeriodSource,
} from '@/lib/billing/core/reporting-period'
import { markPayerPrefixesToppedUp } from '@/lib/billing/core/reporting-usage-epoch'
import { apportionCredits } from '@/lib/billing/credits/conversion'
import { isOrgScopedSubscription } from '@/lib/billing/subscriptions/utils'
import { readRolledUpUsageCost } from '@/lib/billing/usage-rollup/read'
import type { ChargeableUsageLogSource, InternalUsageLogSource } from '@/lib/billing/usage-sources'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'
import { HttpError } from '@/lib/core/utils/http-error'
import { tryAcquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbClient, DbOrTx } from '@/lib/db/types'

const logger = createLogger('UsageLog')

/**
 * Usage log category types.
 *
 * `model_unbilled` is reporting-only — see {@link UNBILLED_USAGE_CATEGORIES}. Code
 * that means "a charge" must not treat it as one.
 */
export type UsageLogCategory = 'model' | 'fixed' | 'tool' | 'model_unbilled'

/**
 * Usage log source types
 */
export type UsageLogSource = InternalUsageLogSource

/**
 * Internal usage_log sources that make up the Sim Chat-family cost breakdown
 * used by legacy billing summaries. Mirrors the source set billed via
 * /api/billing/update-cost.
 */
export const COPILOT_USAGE_SOURCES: UsageLogSource[] = [
  'copilot',
  'workspace-chat',
  'mcp_copilot',
  'mothership_block',
]

/**
 * Categories that record usage Sim does not charge for. Their `cost` is always `0`
 * and their value is the token counts in `metadata`, so usage reporting can show
 * volume that the billing ledger has no reason to know about.
 *
 * These are the only categories exempt from {@link recordUsage}'s `cost > 0` filter, beside an
 * entry its payer's plan includes.
 * Every billing aggregate over usage_log is `SUM(cost)`, so zero-cost rows leave
 * every existing total unchanged.
 */
export const UNBILLED_USAGE_CATEGORIES = [
  'model_unbilled',
] as const satisfies readonly UsageLogCategory[]

const UNBILLED_USAGE_CATEGORY_SET: ReadonlySet<string> = new Set(UNBILLED_USAGE_CATEGORIES)

/** True for a category whose rows are recorded for reporting rather than billing. */
export function isUnbilledUsageCategory(category: UsageLogCategory): boolean {
  return UNBILLED_USAGE_CATEGORY_SET.has(category)
}

/**
 * Metadata for 'model' category charges
 */
export interface ModelUsageMetadata {
  inputTokens: number
  outputTokens: number
  toolCost?: number
}

/**
 * Union type for all usage log metadata types
 */
export type UsageLogMetadata = ModelUsageMetadata | Record<string, unknown> | null

export type BillingEntityType = 'user' | 'organization'

export interface BillingEntity {
  type: BillingEntityType
  id: string
}

/**
 * A single usage entry to be recorded in the usage_log table.
 */
interface UsageEntry {
  category: UsageLogCategory
  source: ChargeableUsageLogSource
  description: string
  cost: number
  /**
   * Covered by the payer's plan: recorded in its own category at cost 0, which no total counts.
   * Only such an entry, or an unbilled one, is kept at cost 0.
   */
  includedInPlan?: boolean
  eventKey?: string
  sourceReference?: string
  metadata?: UsageLogMetadata
}

interface RecordUsageBaseParams {
  /** Actor recorded in usage_log.userId. */
  userId: string
  /** One or more usage_log entries to record. Total cost is derived from these. */
  entries: UsageEntry[]
  /** Workspace context */
  workspaceId?: string
  /** Workflow context */
  workflowId?: string
  /** Execution context */
  executionId?: string
}

/**
 * Parameters for the central recordUsage function.
 * This is the single entry point for all billing mutations.
 *
 * Callers that pass `tx` (e.g. the per-execution advisory-lock reconciliation
 * in the workflow completion path) must pre-resolve the billing context before
 * opening the transaction: resolving it inside would run the subscription
 * lookups on the global pool while the tx already holds a pooled connection,
 * starving the pool under load (see recordCumulativeUsage for the history).
 */
export type RecordUsageParams = RecordUsageBaseParams &
  (
    | {
        /** Transaction the ledger INSERT participates in. */
        tx: DbOrTx
        /** Billing entity scope, resolved before the transaction opened. */
        billingEntity: BillingEntity
        /** Billing period bounds, resolved before the transaction opened. */
        billingPeriod: { start: Date; end: Date }
      }
    | {
        tx?: undefined
        /** Billing entity scope, resolved by caller when already known. */
        billingEntity?: BillingEntity
        /** Billing period bounds, resolved by caller when already known. */
        billingPeriod?: { start: Date; end: Date }
      }
  )

export function stableEventKey(parts: Record<string, unknown>): string {
  const payload = Object.keys(parts)
    .sort()
    .map((key) => `${key}:${String(parts[key] ?? '')}`)
    .join('|')
  return createHash('sha256').update(payload).digest('hex')
}

type ResolvedSubscription = Awaited<ReturnType<typeof getHighestPrioritySubscription>>

export interface BillingContext {
  billingEntity: BillingEntity
  billingPeriod: UsageQueryPeriod
}

export interface UsageQueryPeriod {
  start: Date
  end: Date
  source?: UsagePeriodSource
}

/**
 * Derive an account-only billing entity and period from an already-resolved
 * subscription. Workspace-hosted callers must use `resolveBillingAttribution`
 * so the routed workspace, rather than the actor's subscriptions, selects the
 * payer.
 */
export function deriveBillingContext(
  userId: string,
  subscription: ResolvedSubscription
): BillingContext {
  const billingEntity: BillingEntity =
    subscription && isOrgScopedSubscription(subscription, userId)
      ? { type: 'organization', id: subscription.referenceId }
      : { type: 'user', id: userId }

  const billingPeriod = resolveSubscriptionUsagePeriod(subscription) ?? {
    ...defaultBillingPeriod(),
    source: 'default' as const,
  }

  return { billingEntity, billingPeriod }
}

async function resolveBillingContext(
  userId: string,
  billingEntity?: BillingEntity,
  billingPeriod?: { start: Date; end: Date }
): Promise<BillingContext> {
  if (billingEntity && billingPeriod) {
    return { billingEntity, billingPeriod }
  }

  const subscription = await getHighestPrioritySubscription(userId)
  const derived = deriveBillingContext(userId, subscription)
  return {
    billingEntity: billingEntity ?? derived.billingEntity,
    billingPeriod: billingPeriod ?? derived.billingPeriod,
  }
}

/**
 * Returns attributed ledger usage for a billing entity/period. The ledger is
 * the sole source of truth for usage — there is no userStats baseline.
 *
 * A total over every source is read from the usage cost rollup once its backfill is complete and
 * an operator has set `reads_enabled`, which gives the same exact sum while reading one row per
 * day instead of one per charge (see `lib/billing/usage-rollup/read.ts`); otherwise, and for a
 * source subset, it sums the ledger.
 */
export async function getBillingPeriodUsageCost(
  billingEntity: BillingEntity,
  billingPeriod: UsageQueryPeriod,
  source?: UsageLogSource | UsageLogSource[],
  executor: DbClient = db,
  budgetMs?: number
): Promise<number> {
  const conditions = [
    eq(usageLog.billingEntityType, billingEntity.type),
    eq(usageLog.billingEntityId, billingEntity.id),
    ...(billingPeriod.source === 'reporting'
      ? [gte(usageLog.createdAt, billingPeriod.start), lt(usageLog.createdAt, billingPeriod.end)]
      : [
          eq(usageLog.billingPeriodStart, billingPeriod.start),
          eq(usageLog.billingPeriodEnd, billingPeriod.end),
        ]),
  ]
  if (source) {
    conditions.push(
      Array.isArray(source) ? inArray(usageLog.source, source) : eq(usageLog.source, source)
    )
  }

  const cost = await readLedgerBounded(
    executor,
    async (tx) => {
      const rolledUp = source ? null : await readRolledUpUsageCost(tx, billingEntity, billingPeriod)
      if (rolledUp !== null) return rolledUp
      const [row] = await tx
        .select({
          cost: sql<string>`COALESCE(SUM(${usageLog.cost}), 0)`,
        })
        .from(usageLog)
        .where(and(...conditions))
      return row?.cost
    },
    budgetMs
  )

  return Number.parseFloat(cost ?? '0')
}

/**
 * Counts distinct workflow executions that produced billable ledger entries in
 * an attributed billing period. Multiple line items for one execution count as
 * one run; executions with no billable usage are intentionally excluded.
 *
 * The category filter is what keeps that last clause true now that unbilled rows
 * exist. A BYOK-only run whose base charge is zero writes nothing but a
 * `model_unbilled` row, and without this it would newly appear in a count that
 * feeds the enterprise billing preview — a customer-facing number moving because
 * of a reporting-only row.
 */
export async function getBillingPeriodWorkflowRunCount(
  billingEntity: BillingEntity,
  billingPeriod: UsageQueryPeriod,
  executor: DbClient = db,
  budgetMs?: number
): Promise<number> {
  const [row] = await readLedgerBounded(
    executor,
    (tx) =>
      tx
        .select({
          /**
           * The exclusion goes through `notInArray`, not `<> ALL(${array})`. Interpolating
           * a JavaScript array into a `sql` template emits parenthesized scalar binds —
           * `ALL(($1))` — which Postgres rejects outright with "op ANY/ALL (array)
           * requires array on right side". Unit tests cannot catch it, because `@sim/db`
           * is mocked and no statement is ever rendered.
           */
          workflowRuns:
            sql<number>`COUNT(DISTINCT ${usageLog.executionId}) FILTER (WHERE ${usageLog.source} = 'workflow' AND ${notInArray(usageLog.category, [...UNBILLED_USAGE_CATEGORIES])})`.mapWith(
              Number
            ),
        })
        .from(usageLog)
        .where(
          and(
            eq(usageLog.billingEntityType, billingEntity.type),
            eq(usageLog.billingEntityId, billingEntity.id),
            ...(billingPeriod.source === 'reporting'
              ? [
                  gte(usageLog.createdAt, billingPeriod.start),
                  lt(usageLog.createdAt, billingPeriod.end),
                ]
              : [
                  eq(usageLog.billingPeriodStart, billingPeriod.start),
                  eq(usageLog.billingPeriodEnd, billingPeriod.end),
                ])
          )
        ),
    budgetMs
  )

  return row?.workflowRuns ?? 0
}

/**
 * {@link getBillingPeriodWorkflowRunCount} for a staff-only preview that can do without it:
 * `null` when the count does not finish within {@link WORKFLOW_RUN_COUNT_BUDGET_MS}, so a payer
 * too large to count still gets its preview inside the admin proxy's request timeout.
 */
export async function getBillingPeriodWorkflowRunCountWithinBudget(
  billingEntity: BillingEntity,
  billingPeriod: UsageQueryPeriod
): Promise<number | null> {
  try {
    return await getBillingPeriodWorkflowRunCount(
      billingEntity,
      billingPeriod,
      db,
      WORKFLOW_RUN_COUNT_BUDGET_MS
    )
  } catch (error) {
    if (!isLedgerReadOverBudget(error)) throw error
    logger.warn('Billing period workflow run count exceeded its budget', {
      billingEntityType: billingEntity.type,
      budgetMs: WORKFLOW_RUN_COUNT_BUDGET_MS,
    })
    return null
  }
}

/**
 * Period total plus the portion attributable to `source`, in a single scan.
 *
 * Two separate aggregates over the identical row set double the work and, because
 * they are separate statements, can observe different snapshots — which makes the
 * subset exceeding the total representable. One statement rules that out.
 */
export async function getBillingPeriodUsageCostWithSourceSubset(
  billingEntity: BillingEntity,
  billingPeriod: UsageQueryPeriod,
  source: UsageLogSource[],
  executor: DbClient = db
): Promise<{ total: number; subset: number }> {
  const [row] = await readLedgerBounded(executor, (tx) =>
    tx
      .select({
        total: sql<string>`COALESCE(SUM(${usageLog.cost}), 0)`,
        subset: sql<string>`COALESCE(SUM(${usageLog.cost}) FILTER (WHERE ${inArray(usageLog.source, source)}), 0)`,
      })
      .from(usageLog)
      .where(
        and(
          eq(usageLog.billingEntityType, billingEntity.type),
          eq(usageLog.billingEntityId, billingEntity.id),
          ...(billingPeriod.source === 'reporting'
            ? [
                gte(usageLog.createdAt, billingPeriod.start),
                lt(usageLog.createdAt, billingPeriod.end),
              ]
            : [
                eq(usageLog.billingPeriodStart, billingPeriod.start),
                eq(usageLog.billingPeriodEnd, billingPeriod.end),
              ])
        )
      )
  )

  return {
    total: Number.parseFloat(row?.total ?? '0'),
    subset: Number.parseFloat(row?.subset ?? '0'),
  }
}

/** Each user's cost in the period; a deleted user's unlinked rows are left out. */
export async function getBillingPeriodUsageCostByUser(
  billingEntity: BillingEntity,
  billingPeriod: UsageQueryPeriod,
  source?: UsageLogSource | UsageLogSource[],
  executor: DbClient = db,
  userIds?: readonly string[],
  budgetMs?: number
): Promise<Map<string, number>> {
  if (userIds?.length === 0) return new Map()
  if (userIds && userIds.length > 1_000) {
    throw new Error('Billing usage user filter cannot exceed 1,000 users')
  }
  const conditions = [
    eq(usageLog.billingEntityType, billingEntity.type),
    eq(usageLog.billingEntityId, billingEntity.id),
    ...(billingPeriod.source === 'reporting'
      ? [gte(usageLog.createdAt, billingPeriod.start), lt(usageLog.createdAt, billingPeriod.end)]
      : [
          eq(usageLog.billingPeriodStart, billingPeriod.start),
          eq(usageLog.billingPeriodEnd, billingPeriod.end),
        ]),
  ]
  if (source) {
    conditions.push(
      Array.isArray(source) ? inArray(usageLog.source, source) : eq(usageLog.source, source)
    )
  }
  if (userIds) conditions.push(inArray(usageLog.userId, [...userIds]))

  const rows = await readLedgerBounded(
    executor,
    (tx) =>
      tx
        .select({
          userId: usageLog.userId,
          cost: sql<string>`COALESCE(SUM(${usageLog.cost}), 0)`,
        })
        .from(usageLog)
        .where(and(...conditions))
        .groupBy(usageLog.userId),
    budgetMs
  )

  const usage = new Map<string, number>()
  for (const row of rows) {
    if (row.userId !== null) usage.set(row.userId, Number.parseFloat(row.cost ?? '0'))
  }
  return usage
}

/**
 * Per-user ledger cost for every stamped billing period fully contained in
 * `[from, to]`. Rows are matched on their write-time period stamps
 * (`billing_period_start >= from AND billing_period_end <= to`), not on
 * `created_at`, so a row written moments after rollover but stamped with the
 * prior period is still attributed to that prior period.
 *
 * Used by the cycle-close sweep, whose window is normally exactly one period
 * (`from` = the closed period's start, `to` = its end == the current period's
 * start); a wider window absorbs multi-period catch-up after missed sweeps.
 *
 * With `byStampedStart`, rows match on `billing_period_start` in `[from, to)`
 * whatever their stamped end: a period cut short (a sponsorship continuing on
 * paid at its end date) holds rows stamped with the longer period it was
 * expected to run, which end after `to`.
 *
 * The `null` key holds the usage of deleted users, whose rows outlive them unlinked: it counts
 * toward the period's total like any member's.
 */
export async function getStampedPeriodRangeUsageCostByUser(
  billingEntity: BillingEntity,
  range: { from: Date; to: Date; byStampedStart?: boolean },
  source?: UsageLogSource | UsageLogSource[],
  executor: DbClient = db
): Promise<Map<string | null, number>> {
  const conditions = [
    eq(usageLog.billingEntityType, billingEntity.type),
    eq(usageLog.billingEntityId, billingEntity.id),
    gte(usageLog.billingPeriodStart, range.from),
    range.byStampedStart
      ? lt(usageLog.billingPeriodStart, range.to)
      : lte(usageLog.billingPeriodEnd, range.to),
  ]
  if (source) {
    conditions.push(
      Array.isArray(source) ? inArray(usageLog.source, source) : eq(usageLog.source, source)
    )
  }

  const rows = await readLedgerBounded(executor, (tx) =>
    tx
      .select({
        userId: usageLog.userId,
        cost: sql<string>`COALESCE(SUM(${usageLog.cost}), 0)`,
      })
      .from(usageLog)
      .where(and(...conditions))
      .groupBy(usageLog.userId)
  )

  return new Map(rows.map((row) => [row.userId, Number.parseFloat(row.cost ?? '0')]))
}

/**
 * The `budget_workspace_id` stamp for a row of organization-billed usage in `workspaceId`,
 * evaluated inside the INSERT (SIM-1156): the workspace's id when it has a credit budget and
 * still belongs to the billed organization ({@link budgetAppliesTo}), else null. The stamp is written once:
 * a cumulative top-up updates the row's cost in place and keeps it.
 */
function workspaceBudgetStamp(workspaceId: string, organizationId: string) {
  return sql<string | null>`(
    SELECT ${workspaceUsageBudget.workspaceId} FROM ${workspaceUsageBudget}
    WHERE ${budgetAppliesTo(workspaceId, organizationId)}
  )`
}

/**
 * Records usage as append-only billing events.
 *
 * This intentionally avoids per-event userStats updates: userStats is retained
 * as the pre-cutover period baseline and for low-frequency billing trackers,
 * but usage writes no longer contend on the user_stats row.
 */
export async function recordUsage(params: RecordUsageParams): Promise<void> {
  // The usage ledger is written regardless of BILLING_ENABLED so it is the
  // single, universal source of truth for cost (including self-hosted, where
  // it powers the logs-page cost display). Billing *enforcement* (Stripe /
  // overage) is gated separately by callers, not here.
  const {
    userId,
    entries,
    workspaceId,
    workflowId,
    executionId,
    billingEntity,
    billingPeriod,
    tx,
  } = params

  // An unbilled row is admitted only at exactly zero cost. The category's whole
  // safety argument is that every billing aggregate is `SUM(cost)` and these rows
  // contribute nothing; a nonzero one would quietly move real money.
  const validEntries = entries.filter((e) =>
    isUnbilledUsageCategory(e.category) || e.includedInPlan ? e.cost === 0 : e.cost > 0
  )

  if (validEntries.length === 0) {
    return
  }

  if (workspaceId && (!billingEntity || !billingPeriod)) {
    throw new Error('Workspace usage requires an explicit billing entity and billing period')
  }

  const context = await resolveBillingContext(userId, billingEntity, billingPeriod)
  const budgetWorkspaceId =
    workspaceId && context.billingEntity.type === 'organization'
      ? workspaceBudgetStamp(workspaceId, context.billingEntity.id)
      : null

  const insertedRows = await (tx ?? dbFor('billing'))
    .insert(usageLog)
    .values(
      validEntries.map((entry, index) => {
        const sourceReference =
          entry.sourceReference ??
          [executionId, workflowId, workspaceId, entry.source, entry.description, index]
            .filter((part) => part !== undefined && part !== null && part !== '')
            .join(':')
        const eventKey =
          entry.eventKey ??
          stableEventKey({
            userId,
            source: entry.source,
            category: entry.category,
            description: entry.description,
            sourceReference,
            executionId,
            workflowId,
            workspaceId,
            index,
          })

        return {
          id: generateId(),
          userId,
          category: entry.category,
          source: entry.source,
          description: entry.description,
          metadata: entry.metadata ?? null,
          cost: entry.cost.toString(),
          eventKey,
          billingEntityType: context.billingEntity.type,
          billingEntityId: context.billingEntity.id,
          billingPeriodStart: context.billingPeriod.start,
          billingPeriodEnd: context.billingPeriod.end,
          workspaceId: workspaceId ?? null,
          workflowId: workflowId ?? null,
          executionId: executionId ?? null,
          budgetWorkspaceId,
        }
      })
    )
    .onConflictDoNothing({
      target: usageLog.eventKey,
      where: sql`${usageLog.eventKey} IS NOT NULL`,
    })
    .returning({ cost: usageLog.cost })

  const insertedCost = insertedRows.reduce((sum, row) => sum + Number.parseFloat(row.cost), 0)

  if (insertedRows.length < validEntries.length) {
    logger.debug('Skipped duplicate usage events', {
      userId,
      attemptedEntries: validEntries.length,
      insertedEntries: insertedRows.length,
    })
  }

  logger.debug('Recorded usage', {
    userId,
    totalCost: insertedCost,
    entryCount: validEntries.length,
    sources: [...new Set(validEntries.map((e) => e.source))],
  })
}

/**
 * Floating-point tolerance for cumulative cost comparison. Costs are dollars;
 * a sub-microcent difference is treated as "no change" so a DB round-trip
 * (decimal string -> float) can't manufacture a spurious top-up.
 */
export const CUMULATIVE_COST_EPSILON = 1e-9

/**
 * Decide whether an incoming CUMULATIVE cost for a request should bill, given
 * what has already been recorded for it.
 *
 * Billing is a monotonic top-up: only a strictly-higher cumulative bills, and
 * it bills just the delta above what's recorded; a same-or-lower cumulative is
 * a no-op. This is the core invariant that makes repeated flushes of a single
 * request converge to the true total exactly once — a partial mid-loop flush
 * (e.g. after a provider error), the recovered terminal flush, and abort-race
 * duplicates all reconcile to the maximum cumulative with no under- or
 * over-billing, independent of arrival order.
 */
export function resolveCumulativeTopUp(
  recordedCost: number,
  incomingCost: number
): { shouldBill: boolean; delta: number; newTotal: number } {
  if (incomingCost <= recordedCost + CUMULATIVE_COST_EPSILON) {
    return { shouldBill: false, delta: 0, newTotal: recordedCost }
  }
  return { shouldBill: true, delta: incomingCost - recordedCost, newTotal: incomingCost }
}

export interface RecordCumulativeUsageParams {
  /** Actor recorded in usage_log.userId. */
  userId: string
  workspaceId?: string
  /** Exact workspace payer, required whenever workspaceId is present. */
  billingEntity?: BillingEntity
  /** Exact workspace payer period, required whenever workspaceId is present. */
  billingPeriod?: { start: Date; end: Date }
  source: ChargeableUsageLogSource
  /** Model name, stored as the row description. */
  model: string
  /** The request's CUMULATIVE cost so far (not a per-leg delta). */
  cost: number
  /** Stable per-request key; the single ledger row is keyed on this. */
  eventKey: string
  metadata?: UsageLogMetadata
  /**
   * The Stripe-period subscription that pays for this request. When given, a top-up that
   * arrives after that subscription has moved past the period of the request's latest row is
   * recorded in a new row stamped with the subscription's current period, so a request that
   * outlives its billing period is invoiced by the period it was spent in rather than topping up
   * a period that has already been closed. A charge into a period the subscription's close marker
   * has already passed (its terminal settlement) throws {@link CumulativeUsagePeriodClosedError}.
   * Omit it for reporting-window and free payers.
   *
   * Mixed versions: code that predates period rows reads only the request key. If such code
   * (during a deploy, or after a rollback) handles a later callback for a request that already
   * has period rows, it re-adds those rows' amount to the first row. That only double-counts
   * when it lands between the rollover and that period's close, which waits at least an hour,
   * and only for runs spanning a rollover; the exposure is one run's post-rollover spend, cents
   * to dollars.
   */
  payerSubscriptionId?: string
}

export interface RecordCumulativeUsageResult {
  /** True when a new (delta) charge was recorded for this flush. */
  billed: boolean
  /** Amount newly charged by this flush (0 on a duplicate/lower flush). */
  delta: number
  /** The request's recorded cumulative cost after this flush. */
  total: number
  /** The billing period of the row this flush wrote to, or of the request's latest row. */
  billingPeriod: { start: Date; end: Date }
}

/**
 * The most period rows one request may span: its first row plus one per later billing period.
 * A request still billing twelve periods after it started is refused rather than scanned.
 */
const MAX_CUMULATIVE_PERIOD_ROWS = 12

/**
 * The ledger key of the `index`-th period a cumulative request rolled into; 0 is the request key.
 * The cost callback refuses a request key containing `@`, so these never collide with another
 * request's.
 */
function cumulativePeriodEventKey(eventKey: string, index: number): string {
  return index === 0 ? eventKey : `${eventKey}@${index}`
}

/** Decimal places kept when period row costs are summed or subtracted as floats. */
const PERIOD_COST_DECIMALS = 12

function sumLedgerCost(rows: readonly { cost: string }[]): number {
  if (rows.length <= 1) return rows[0] ? Number.parseFloat(rows[0].cost) : 0
  const total = rows.reduce((sum, row) => sum + Number.parseFloat(row.cost), 0)
  return Number(total.toFixed(PERIOD_COST_DECIMALS))
}

const CUMULATIVE_TOKEN_FIELDS = ['inputTokens', 'outputTokens'] as const

/**
 * A period row's share of a cumulative callback's token counts: the cumulative counts minus what
 * the request's other rows already hold, so summing the rows never counts a token twice.
 */
function periodUsageMetadata(
  metadata: UsageLogMetadata | undefined,
  otherRows: readonly { metadata: unknown }[]
): UsageLogMetadata | undefined {
  const cumulative = toRecordOrNull(metadata)
  if (!cumulative || otherRows.length === 0) return metadata
  const share: Record<string, unknown> = { ...cumulative }
  for (const field of CUMULATIVE_TOKEN_FIELDS) {
    const total = toNumberOrNull(cumulative[field])
    if (total === null) continue
    const recorded = otherRows.reduce(
      (sum, row) => sum + (toNumberOrNull(toRecordOrNull(row.metadata)?.[field]) ?? 0),
      0
    )
    share[field] = Math.max(0, total - recorded)
  }
  return share
}

export type CumulativeUsageContextField =
  'actor' | 'workspace' | 'billing entity' | 'billing period'

export class CumulativeUsageContextMismatchError extends Error {
  constructor(
    readonly eventKey: string,
    readonly mismatchedFields: readonly CumulativeUsageContextField[]
  ) {
    super(
      `Cumulative usage event "${eventKey}" is already bound to a different billing context (${mismatchedFields.join(', ')})`
    )
    this.name = 'CumulativeUsageContextMismatchError'
  }
}

/**
 * A cumulative charge whose billing period the payer has already settled: the subscription ended
 * and its final invoice summed that period. The charge is refused rather than recorded where no
 * invoice will ever read it.
 */
export class CumulativeUsagePeriodClosedError extends Error {
  constructor(
    readonly eventKey: string,
    readonly billingPeriod: { start: Date; end: Date }
  ) {
    super(
      `Cumulative usage event "${eventKey}" targets a billing period that has already been settled`
    )
    this.name = 'CumulativeUsagePeriodClosedError'
  }
}

/**
 * A cumulative charge that would roll its request into one billing period more than
 * {@link MAX_CUMULATIVE_PERIOD_ROWS} allows. No retry can record it, so the callback is refused
 * for reconciliation rather than retried.
 */
export class CumulativeUsagePeriodLimitError extends Error {
  constructor(readonly eventKey: string) {
    super(`Cumulative usage event "${eventKey}" spans too many billing periods`)
    this.name = 'CumulativeUsagePeriodLimitError'
  }
}

/**
 * Another attempt of the same request holds its ledger lock, so this one cannot know whether that
 * attempt's charge will land. Waiting would only hold a connection for an answer the caller gets by
 * retrying later: the monotonic top-up applies whichever cumulative arrives once.
 */
export class CumulativeUsageInFlightError extends Error {
  constructor(readonly eventKey: string) {
    super(`Cumulative usage event "${eventKey}" is already being recorded`)
    this.name = 'CumulativeUsageInFlightError'
  }
}

interface CumulativeUsageLedgerBinding {
  userId: string | null
  workspaceId: string | null
  billingEntityType: BillingEntityType | null
  billingEntityId: string | null
  billingPeriodStart: Date | null
  billingPeriodEnd: Date | null
}

function assertCumulativeUsageLedgerBinding(
  existing: CumulativeUsageLedgerBinding,
  expected: {
    userId: string
    workspaceId?: string
    billingContext: BillingContext
    eventKey: string
    /**
     * A request whose first charge landed after its period closed, or after an anchor reset moved
     * its start forward, is stamped with a later one.
     */
    allowLaterPeriod?: boolean
  }
): void {
  const mismatchedFields: CumulativeUsageContextField[] = []
  if (existing.userId !== expected.userId) {
    mismatchedFields.push('actor')
  }
  if (existing.workspaceId !== (expected.workspaceId ?? null)) {
    mismatchedFields.push('workspace')
  }
  if (
    existing.billingEntityType !== expected.billingContext.billingEntity.type ||
    existing.billingEntityId !== expected.billingContext.billingEntity.id
  ) {
    mismatchedFields.push('billing entity')
  }
  const frozenPeriod = expected.billingContext.billingPeriod
  const samePeriod =
    existing.billingPeriodStart?.getTime() === frozenPeriod.start.getTime() &&
    existing.billingPeriodEnd?.getTime() === frozenPeriod.end.getTime()
  // The same forward-only rule that rolls a charge into a new period row.
  const laterPeriod =
    expected.allowLaterPeriod === true &&
    existing.billingPeriodStart !== null &&
    existing.billingPeriodStart.getTime() > frozenPeriod.start.getTime()
  // A reporting period counts rows by creation time, so its stamp binds nothing, and a contract
  // that has since moved onto Stripe's period has had its rows restamped.
  const stampBinds = frozenPeriod.source !== 'reporting'
  if (stampBinds && !samePeriod && !laterPeriod) {
    mismatchedFields.push('billing period')
  }

  if (mismatchedFields.length > 0) {
    throw new CumulativeUsageContextMismatchError(expected.eventKey, mismatchedFields)
  }
}

/**
 * PostgreSQL 17+ bounds the transaction's statements and the idle time between
 * them; older supported servers bound each idle interval instead, alongside the
 * per-statement budget. Both release an idle lock holder without waiting for its
 * application process to resume. Neither bounds COMMIT: a commit waiting for a
 * synchronous standby keeps its locks, including the request's ledger lock, until
 * the standby confirms, however long that takes. `lock_timeout` bounds the row
 * locks taken under the ledger lock; the ledger lock itself is never waited for.
 */
const CUMULATIVE_FLUSH_TRANSACTION_TIMEOUT_MS = 4_000
const CUMULATIVE_FLUSH_STATEMENT_TIMEOUT_MS = 3_500
const CUMULATIVE_FLUSH_LOCK_TIMEOUT_MS = 3_000
const CUMULATIVE_FLUSH_SLOW_MS = 1_000

type CumulativeUsageStage = 'pool' | 'configure' | 'lock' | 'read' | 'write' | 'commit'

/**
 * Record a request's CUMULATIVE cost idempotently with monotonic top-up.
 *
 * Keeps exactly ONE usage_log row per `eventKey` holding the MAX cumulative
 * cost ever submitted for the request, billing only the incremental delta on
 * each flush. A per-key transactional advisory lock serializes concurrent
 * flushes so the read-then-write — including the first insert — is race-free
 * (no two flushes can both believe they are first and clobber each other).
 * An existing row must match the incoming actor, workspace, payer, and billing
 * period before either a duplicate no-op or a top-up is accepted.
 * The billing context is resolved BEFORE the transaction. The lock is taken
 * without waiting: a held lock means another attempt of the same request is
 * still being recorded (possibly committing behind a synchronous standby), and
 * this attempt throws {@link CumulativeUsageInFlightError} instead of holding a
 * connection while it waits. The critical section uses one SELECT plus one
 * INSERT/UPDATE on a single connection.
 *
 * Because every leg flushes its cumulative and this converges to the max,
 * there is no under-billing if the request recovers after a partial flush, no
 * over-billing from duplicate/abort-race flushes, and no lost billing if the
 * process dies between legs — each leg's cost is durably recorded as it lands.
 */
export async function recordCumulativeUsage(
  params: RecordCumulativeUsageParams
): Promise<RecordCumulativeUsageResult> {
  const {
    userId,
    workspaceId,
    billingEntity,
    billingPeriod,
    source,
    model,
    cost,
    eventKey,
    metadata,
    payerSubscriptionId,
  } = params

  if (workspaceId && (!billingEntity || !billingPeriod)) {
    throw new Error('Workspace usage requires an explicit billing entity and billing period')
  }

  const billingContext = await resolveBillingContext(userId, billingEntity, billingPeriod)

  const startedAt = Date.now()
  let stage: CumulativeUsageStage = 'pool'
  let stageStartedAt = startedAt
  const stageDurationsMs: Partial<Record<CumulativeUsageStage, number>> = {}
  let succeeded = false
  let pgCode: string | undefined
  let inFlight = false
  let toppedUpRowCreatedAt: Date | undefined
  const enterStage = (nextStage: CumulativeUsageStage) => {
    const now = Date.now()
    stageDurationsMs[stage] = now - stageStartedAt
    stage = nextStage
    stageStartedAt = now
  }

  try {
    const result = await dbFor('billing').transaction(async (tx) => {
      enterStage('configure')
      await tx.execute(sql`
        select
          set_config(
            case when current_setting('transaction_timeout', true) is null
              then 'idle_in_transaction_session_timeout'
              else 'transaction_timeout'
            end,
            ${`${CUMULATIVE_FLUSH_TRANSACTION_TIMEOUT_MS}ms`},
            true
          ),
          set_config('statement_timeout', ${`${CUMULATIVE_FLUSH_STATEMENT_TIMEOUT_MS}ms`}, true),
          set_config('lock_timeout', ${`${CUMULATIVE_FLUSH_LOCK_TIMEOUT_MS}ms`}, true)
      `)
      enterStage('lock')
      if (!(await tryAcquireAdvisoryXactLock(tx, 'usage_log_event', eventKey))) {
        throw new CumulativeUsageInFlightError(eventKey)
      }

      enterStage('read')
      const rows = await tx
        .select({
          id: usageLog.id,
          eventKey: usageLog.eventKey,
          cost: usageLog.cost,
          metadata: usageLog.metadata,
          userId: usageLog.userId,
          workspaceId: usageLog.workspaceId,
          billingEntityType: usageLog.billingEntityType,
          billingEntityId: usageLog.billingEntityId,
          billingPeriodStart: usageLog.billingPeriodStart,
          billingPeriodEnd: usageLog.billingPeriodEnd,
          createdAt: usageLog.createdAt,
        })
        .from(usageLog)
        .where(
          payerSubscriptionId
            ? inArray(
                usageLog.eventKey,
                Array.from({ length: MAX_CUMULATIVE_PERIOD_ROWS }, (_, index) =>
                  cumulativePeriodEventKey(eventKey, index)
                )
              )
            : eq(usageLog.eventKey, eventKey)
        )
        .limit(MAX_CUMULATIVE_PERIOD_ROWS)

      // Period rows are written in order under this lock, so they are the keys 0..n-1.
      const chain = payerSubscriptionId
        ? Array.from({ length: rows.length }, (_, index) =>
            rows.find((row) => row.eventKey === cumulativePeriodEventKey(eventKey, index))
          ).filter((row) => row !== undefined)
        : rows.slice(0, 1)
      if (payerSubscriptionId && chain.length !== rows.length) {
        throw new Error(`Cumulative usage event "${eventKey}" has a gap in its period rows`)
      }
      const [anchor] = chain
      if (anchor) {
        assertCumulativeUsageLedgerBinding(anchor, {
          userId,
          workspaceId,
          billingContext,
          eventKey,
          allowLaterPeriod: Boolean(payerSubscriptionId),
        })
      }

      const latest = chain.at(-1)
      const latestPeriod =
        latest?.billingPeriodStart && latest.billingPeriodEnd
          ? { start: latest.billingPeriodStart, end: latest.billingPeriodEnd }
          : billingContext.billingPeriod
      const recorded = sumLedgerCost(chain)
      const { shouldBill, delta, newTotal } = resolveCumulativeTopUp(recorded, cost)

      if (!shouldBill) {
        enterStage('commit')
        return { billed: false, delta: 0, total: recorded, billingPeriod: latestPeriod }
      }

      // The payer's current period and close marker, share-locked so a change to either (a
      // rollover, an anchor reset inside the old period, or a terminal settlement) waits for this
      // write to commit, and whatever a close later sums for the old period is final.
      const [currentPeriod] = payerSubscriptionId
        ? await tx
            .select({
              start: subscriptionTable.periodStart,
              end: subscriptionTable.periodEnd,
              closedThrough: subscriptionTable.lastClosedPeriodStart,
            })
            .from(subscriptionTable)
            .where(eq(subscriptionTable.id, payerSubscriptionId))
            .for('share')
            .limit(1)
        : []

      // Only ever forward: a subscription period that does not start after the latest row's
      // keeps topping up that row, whatever the wall clock or a replayed webhook says. A start
      // that moved forward inside the old period (anchor reset, resync) still rolls, so the old
      // period's close is never topped up after the fact.
      const rolledPeriod =
        currentPeriod?.start &&
        currentPeriod.end &&
        currentPeriod.start.getTime() > latestPeriod.start.getTime()
          ? { start: currentPeriod.start, end: currentPeriod.end }
          : null
      if (rolledPeriod && latest && chain.length >= MAX_CUMULATIVE_PERIOD_ROWS) {
        throw new CumulativeUsagePeriodLimitError(eventKey)
      }
      // A marker at or past the target period's end means that period is already settled — a
      // terminal settlement marks it whatever the subscription's bounds — so nothing would
      // ever invoice this charge.
      const targetPeriod = rolledPeriod ?? latestPeriod
      if (
        currentPeriod?.closedThrough &&
        currentPeriod.closedThrough.getTime() >= targetPeriod.end.getTime()
      ) {
        throw new CumulativeUsagePeriodClosedError(eventKey, targetPeriod)
      }

      enterStage('write')
      /**
       * A top-up keeps the row's budget stamp and `created_at`: one in-flight request spanning a
       * budget being set, cleared or moved counts where its first row landed. A request whose
       * first row predates a budget stays on the member cap, one stamped before a clear or move
       * stays on that budget, and a top-up counts in the budget month the row was created in.
       * Restamping instead would move the row's earlier spend with it. Bounded by that one
       * request; the payer pool always counts it (SIM-1156).
       */
      if (latest && !rolledPeriod) {
        const otherRows = chain.slice(0, -1)
        const latestCost =
          otherRows.length === 0
            ? newTotal
            : Number((newTotal - sumLedgerCost(otherRows)).toFixed(PERIOD_COST_DECIMALS))
        await tx
          .update(usageLog)
          .set({
            cost: latestCost.toString(),
            metadata: periodUsageMetadata(metadata, otherRows) ?? null,
          })
          .where(eq(usageLog.id, latest.id))
        toppedUpRowCreatedAt = latest.createdAt
        enterStage('commit')
        return { billed: true, delta, total: newTotal, billingPeriod: latestPeriod }
      }

      const rowMetadata = periodUsageMetadata(metadata, chain)
      await recordUsage({
        userId,
        workspaceId,
        tx,
        billingEntity: billingContext.billingEntity,
        billingPeriod: targetPeriod,
        entries: [
          {
            category: 'model',
            source,
            description: model,
            cost: chain.length === 0 ? newTotal : Number(delta.toFixed(PERIOD_COST_DECIMALS)),
            eventKey: cumulativePeriodEventKey(eventKey, chain.length),
            sourceReference: eventKey,
            ...(rowMetadata ? { metadata: rowMetadata } : {}),
          },
        ],
      })
      enterStage('commit')
      return {
        billed: true,
        delta,
        total: newTotal,
        billingPeriod: { start: targetPeriod.start, end: targetPeriod.end },
      }
    })
    succeeded = true
    if (toppedUpRowCreatedAt) {
      markPayerPrefixesToppedUp(billingContext.billingEntity, toppedUpRowCreatedAt)
    }
    return result
  } catch (error) {
    pgCode = getPostgresErrorCode(error)
    // Another attempt holding the lock is an answer, not a slow transaction; the route logs it.
    if (error instanceof CumulativeUsageInFlightError) inFlight = true
    throw error
  } finally {
    const now = Date.now()
    stageDurationsMs[stage] = now - stageStartedAt
    const durationMs = now - startedAt
    if (!inFlight && (!succeeded || durationMs >= CUMULATIVE_FLUSH_SLOW_MS)) {
      logger.warn('Cumulative usage transaction did not complete promptly', {
        eventKey,
        succeeded,
        stage,
        durationMs,
        stageDurationsMs,
        ...(pgCode ? { pgCode } : {}),
      })
    }
  }
}

interface UsageLogFilter {
  source?: UsageLogSource | UsageLogSource[]
  workspaceId?: string
  startDate?: Date
  /**
   * Inclusive by default, which is what the personal credit-usage surfaces have
   * always meant by it.
   */
  endDate?: Date
  /**
   * Treat {@link endDate} as exclusive instead.
   *
   * Analytics windows are half-open `[start, end)` — a billing period's end
   * instant is the next period's start — so a row stamped exactly on the
   * boundary belongs to the next window. Without this the event list and the
   * export counted it while the summary and breakdowns did not, and the two
   * disagreed by one row at exactly the moment a period rolls over.
   */
  endDateExclusive?: boolean
  /**
   * Match the stamped billing period instead of a `created_at` range.
   *
   * A stripe or default period is what rows are *stamped* with, and that is the
   * predicate every analytics read uses for it. Filtering the same window on
   * `created_at` selects a different set — a row created inside the period but
   * stamped to another, or the reverse — so the event list and the CSV covered
   * different rows than the totals above them. Mutually exclusive with
   * {@link startDate}/{@link endDate}; a reporting period and a plain range still
   * use those, exactly as `buildUsageAnalyticsScope` does.
   */
  billingPeriod?: { start: Date; end: Date }
}

type UsageLogScope =
  | { kind: 'user'; userId: string }
  | { kind: 'workspace'; workspaceId: string }
  /** Every event billed to a payer, regardless of which actor or workspace produced it. */
  | { kind: 'billingEntity'; entity: BillingEntity }

function scopeCondition(scope: UsageLogScope) {
  if (scope.kind === 'user') return eq(usageLog.userId, scope.userId)
  if (scope.kind === 'workspace') return eq(usageLog.workspaceId, scope.workspaceId)
  return and(
    eq(usageLog.billingEntityType, scope.entity.type),
    eq(usageLog.billingEntityId, scope.entity.id)
  )
}

function buildUsageLogConditions(scope: UsageLogScope, filter: UsageLogFilter) {
  const conditions = [scopeCondition(scope)]
  if (filter.source) {
    conditions.push(
      Array.isArray(filter.source)
        ? inArray(usageLog.source, filter.source)
        : eq(usageLog.source, filter.source)
    )
  }
  if (filter.workspaceId) conditions.push(eq(usageLog.workspaceId, filter.workspaceId))
  if (filter.billingPeriod) {
    conditions.push(
      eq(usageLog.billingPeriodStart, filter.billingPeriod.start),
      eq(usageLog.billingPeriodEnd, filter.billingPeriod.end)
    )
    return conditions
  }
  if (filter.startDate) conditions.push(gte(usageLog.createdAt, filter.startDate))
  if (filter.endDate) {
    conditions.push(
      filter.endDateExclusive
        ? lt(usageLog.createdAt, filter.endDate)
        : lte(usageLog.createdAt, filter.endDate)
    )
  }
  return conditions
}

/**
 * Apportions credits across every log matching the filter (not just one
 * page), so a row's `creditCost` is identical everywhere it's shown — the
 * paginated list and the CSV export both call this rather than each
 * apportioning their own subset, which would let the same row disagree
 * between the two (or between pages of the same list) since apportionment
 * depends on the complete set's total.
 */
export async function getUsageCreditsByLogId(
  userId: string,
  filter: UsageLogFilter
): Promise<Record<string, number>> {
  const rows = await dbReplica
    .select({ id: usageLog.id, cost: usageLog.cost })
    .from(usageLog)
    .where(and(...buildUsageLogConditions({ kind: 'user', userId }, filter)))
    .orderBy(desc(usageLog.createdAt), desc(usageLog.id))

  return apportionCredits(
    rows.map((row) => ({ key: row.id, dollars: Number.parseFloat(row.cost) }))
  )
}

/**
 * Caller-facing message for a `cursor` that names no usage event.
 *
 * This ledger's cursor is a raw `usage_log.id` resolved by lookup rather than an
 * opaque keyset cursor, so a value that resolves to no row carries no position at
 * all. Applying no cursor condition in that case — the previous behaviour — restarts
 * the sequence at page 1 while still reporting `hasMore`, so a pager that persisted a
 * cursor across a deploy, or across environments, walks the first page forever and
 * counts the same credits on every lap. Rejecting it makes the failure visible on the
 * request that caused it.
 *
 * The wording deliberately does not reuse `INVALID_CURSOR_MESSAGE`: that message names
 * `sortBy`/`sortOrder`, and this collection accepts neither param, so it would send the
 * caller to look for a knob that does not exist. The actionable half — restart without
 * a cursor — is the same.
 */
export const UNKNOWN_CURSOR_MESSAGE =
  'cursor does not identify a usage event. Restart pagination without a cursor; a cursor is only valid against the ledger it was issued from.'

/**
 * The rejection for an unresolvable `cursor`, classified for both kinds of caller
 * this shared ledger has.
 *
 * The v2 route reads the classification off the `cause` chain
 * (`asOrchestrationError` walks it) and renders the v2 `BAD_REQUEST` envelope. The
 * session-only internal route (`GET /api/users/me/usage-logs`) is a raw
 * `withRouteHandler` with no error policy, and its `readTypedError` matches
 * `instanceof HttpError` only — so an `OrchestrationError` alone would have made a
 * hand-typed `?cursor=` a 500 there. Being both at once is what keeps every surface
 * on 400 without either one having to learn about the other.
 *
 * `message` is the caller-facing constant above, so forwarding it verbatim (which is
 * what `withRouteHandler` does for an `HttpError`) exposes nothing internal.
 */
export class UnknownUsageCursorError extends HttpError {
  readonly statusCode = 400

  constructor() {
    super(UNKNOWN_CURSOR_MESSAGE, {
      cause: new OrchestrationError('validation', UNKNOWN_CURSOR_MESSAGE),
    })
    this.name = 'UnknownUsageCursorError'
  }
}

/**
 * Options for querying usage logs
 */
export interface GetUsageLogsOptions {
  /** Filter by source */
  source?: UsageLogSource | UsageLogSource[]
  /** Filter by workspace */
  workspaceId?: string
  /** Start date (inclusive) */
  startDate?: Date
  /** End date (inclusive, unless {@link endDateExclusive}) */
  endDate?: Date
  /**
   * Treat {@link endDate} as exclusive, matching a half-open analytics window.
   * See {@link UsageLogFilter.endDateExclusive}.
   */
  endDateExclusive?: boolean
  /**
   * Match the stamped billing period instead of a `created_at` range, so a
   * ledger listing covers the same rows an analytics read of the same window
   * does. See {@link UsageLogFilter.billingPeriod}.
   */
  billingPeriod?: { start: Date; end: Date }
  /** Maximum number of results */
  limit?: number
  /** Cursor for pagination (log ID) */
  cursor?: string
  keyset?: { sortOrder: ListSortOrder; cursorKeys?: CursorKey[] }
  /**
   * Whether to compute the full-filter `summary` aggregate (default `true`).
   * A cursor-paginated caller collecting every page (e.g. a CSV export) only
   * needs `logs` from each page and would otherwise pay for the same
   * cursor-independent `SUM`/`GROUP BY` scan once per page for a result it
   * never reads — set `false` to skip it.
   */
  includeSummary?: boolean
}

/**
 * Usage log entry returned from queries
 */
interface UsageLogEntry {
  id: string
  createdAt: string
  category: UsageLogCategory
  source: UsageLogSource
  description: string
  metadata?: UsageLogMetadata
  cost: number
  workspaceId?: string
  workflowId?: string
  /** Name of the referenced workflow, when `workflowId` resolves to one. */
  workflowName?: string
  executionId?: string
}

/**
 * Result from getUserUsageLogs
 */
export interface UsageLogsResult {
  logs: UsageLogEntry[]
  /** `{ totalCost: 0, bySource: {} }` when `includeSummary` is `false`. */
  summary: {
    totalCost: number
    bySource: Partial<Record<UsageLogSource, number>>
  }
  pagination: {
    nextCursor?: string
    nextCursorKeys?: CursorKey[] | null
    hasMore: boolean
  }
}

const USAGE_LOG_KEYS = [
  timestampKey(usageLog.createdAt, (row: { createdAt: Date; id: string }) => row.createdAt),
  textKey(usageLog.id, (row: { createdAt: Date; id: string }) => row.id),
]

/** The position a log-id `cursor` resumes after, at the precision `created_at` stores. */
const USAGE_LOG_ID_CURSOR_KEYS = [
  preciseTimestampKey(
    usageLog.createdAt,
    (row: { createdAt: string; id: string }) => row.createdAt
  ),
  textKey(usageLog.id, (row: { createdAt: string; id: string }) => row.id),
]

/**
 * Gets one bounded usage-log page for an explicit actor or workspace scope.
 */
async function getUsageLogs(
  scope: UsageLogScope,
  options: GetUsageLogsOptions = {}
): Promise<UsageLogsResult> {
  const {
    source,
    workspaceId,
    startDate,
    endDate,
    endDateExclusive,
    billingPeriod,
    limit = 50,
    cursor,
    keyset,
    includeSummary = true,
  } = options

  try {
    const conditions = buildUsageLogConditions(scope, {
      source,
      workspaceId,
      startDate,
      endDate,
      endDateExclusive,
      billingPeriod,
    })

    if (keyset) {
      const after = resumeKeyset(USAGE_LOG_KEYS, keyset.cursorKeys, keyset.sortOrder)
      if (after) conditions.push(after)
    } else if (cursor) {
      /**
       * Cursor resolution stays on the primary: the page itself reads a
       * load-balanced replica, and a laggier sibling replica missing the
       * cursor row would reject a cursor that is in fact resumable.
       *
       * The position is read as text at the stored microsecond precision. A JS
       * `Date` keeps only milliseconds, so comparing against one skipped every
       * row after the cursor that shares its millisecond.
       */
      const [cursorLog] = await db
        .select({ createdAt: preciseTimestampText(usageLog.createdAt) })
        .from(usageLog)
        .where(eq(usageLog.id, cursor))
        .limit(1)
      const after =
        cursorLog && keysetAfter(USAGE_LOG_ID_CURSOR_KEYS, [cursorLog.createdAt, cursor], 'desc')
      if (!after) throw new UnknownUsageCursorError()
      conditions.push(after)
    }

    const logs = await dbReplica
      .select({
        id: usageLog.id,
        createdAt: usageLog.createdAt,
        category: usageLog.category,
        source: usageLog.source,
        description: usageLog.description,
        metadata: usageLog.metadata,
        cost: usageLog.cost,
        workspaceId: usageLog.workspaceId,
        workflowId: usageLog.workflowId,
        workflowName: workflow.name,
        executionId: usageLog.executionId,
      })
      .from(usageLog)
      .leftJoin(workflow, eq(usageLog.workflowId, workflow.id))
      .where(and(...conditions))
      .orderBy(
        ...(keyset
          ? listOrderBy(keysetColumns(USAGE_LOG_KEYS), keyset.sortOrder)
          : [desc(usageLog.createdAt), desc(usageLog.id)])
      )
      .limit(limit + 1)

    const hasMore = logs.length > limit
    const page = keyset ? keysetPage(USAGE_LOG_KEYS, logs, limit) : undefined
    const resultLogs = page?.data ?? (hasMore ? logs.slice(0, limit) : logs)

    const transformedLogs: UsageLogEntry[] = resultLogs.map((log) => ({
      id: log.id,
      createdAt: log.createdAt.toISOString(),
      category: log.category as UsageLogCategory,
      source: log.source as UsageLogSource,
      description: log.description,
      ...(log.metadata ? { metadata: log.metadata as UsageLogMetadata } : {}),
      cost: Number.parseFloat(log.cost),
      ...(log.workspaceId ? { workspaceId: log.workspaceId } : {}),
      ...(log.workflowId ? { workflowId: log.workflowId } : {}),
      ...(log.workflowName ? { workflowName: log.workflowName } : {}),
      ...(log.executionId ? { executionId: log.executionId } : {}),
    }))

    const bySource: Record<string, number> = {}
    let totalCost = 0

    if (includeSummary) {
      const summaryConditions = buildUsageLogConditions(scope, {
        source,
        workspaceId,
        startDate,
        endDate,
        endDateExclusive,
        billingPeriod,
      })

      const summaryResult = await dbReplica
        .select({
          source: usageLog.source,
          totalCost: sql<string>`SUM(${usageLog.cost})`,
        })
        .from(usageLog)
        .where(and(...summaryConditions))
        .groupBy(usageLog.source)

      for (const row of summaryResult) {
        const sourceCost = Number.parseFloat(row.totalCost || '0')
        bySource[row.source] = sourceCost
        totalCost += sourceCost
      }
    }

    return {
      logs: transformedLogs,
      summary: {
        totalCost,
        bySource,
      },
      pagination: {
        ...(page ? { nextCursorKeys: page.nextCursorKeys } : {}),
        nextCursor:
          hasMore && resultLogs.length > 0 ? resultLogs[resultLogs.length - 1].id : undefined,
        hasMore,
      },
    }
  } catch (error) {
    /**
     * A classified failure is caller-fixable and already carries the message the
     * surface will render, so it is reported as a warning rather than joining the
     * genuine faults this logger's error volume is watched for.
     */
    if (asOrchestrationError(error)) {
      logger.warn('Rejected a usage-log query', { error: toError(error).message, scope })
      throw error
    }
    logger.error('Failed to get usage logs', {
      error: toError(error).message,
      scope,
      options,
    })
    throw error
  }
}

/** Gets usage logs whose actor is the selected user. */
export function getUserUsageLogs(
  userId: string,
  options: GetUsageLogsOptions = {}
): Promise<UsageLogsResult> {
  return getUsageLogs({ kind: 'user', userId }, options)
}

/**
 * Gets every usage event billed to a payer, regardless of actor or workspace.
 *
 * This is the organization-wide ledger the usage panel pages through. It reuses this
 * module's keyset pagination, cursor handling, and workflow-name join rather than
 * reimplementing them — the only thing it adds is the scope predicate.
 */
export function getBillingEntityUsageLogs(
  entity: BillingEntity,
  options: GetUsageLogsOptions = {}
): Promise<UsageLogsResult> {
  return getUsageLogs({ kind: 'billingEntity', entity }, options)
}

/** Gets usage logs attributed to the selected workspace, regardless of actor. */
export function getWorkspaceUsageLogs(
  workspaceId: string,
  options: Omit<GetUsageLogsOptions, 'workspaceId'> = {}
): Promise<UsageLogsResult> {
  return getUsageLogs({ kind: 'workspace', workspaceId }, options)
}
