import { LRUCache } from 'lru-cache'
import { USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'
import {
  type AttributedUsageLimitsResult,
  type BillingAttributionSnapshot,
  checkAttributedUsageLimits,
} from '@/lib/billing/core/attribution'
import { resolveBudgetMonth } from '@/lib/billing/core/reporting-period'
import { coalesceLocally } from '@/lib/concurrency/singleflight'

/**
 * How long a usage-gate answer stays usable on the high-frequency paths.
 *
 * The gate sums the payer's usage ledger for the billing period, which grows
 * with the payer's activity, so a large organization scans its whole period on
 * every uncached call. Bulk ingestion re-checks per document and knowledge
 * search checks per query. A payer who crosses their limit keeps going for at
 * most this long, so only an admission with ample headroom is held this long
 * (see {@link usageAdmissionTtlMs}). Five minutes: the sum is a few hundred
 * milliseconds for a busy payer, and a minute made every search after a pause
 * pay it.
 */
export const USAGE_GATE_TTL_MS = 5 * 60 * 1000

/**
 * How long an admission near its limit stays usable. Every spend landing
 * inside this window is spend past the limit nobody bills (a free plan) or
 * past a cap the payer set, so it is short; it stays above zero so a burst of
 * executions or model steps from one payer shares a read instead of summing
 * the ledger on each. Staleness is this plus any lag in the usage read itself.
 */
export const NEAR_LIMIT_USAGE_GATE_TTL_MS = 10 * 1000

/**
 * An admission is near its limit when the remaining headroom is under the
 * larger of this floor and {@link NEAR_LIMIT_HEADROOM_SHARE} of the limit. The
 * floor puts every free-plan payer permanently near its limit; the share keeps
 * a large pool from caching its last stretch.
 */
const NEAR_LIMIT_HEADROOM_FLOOR_USD = 25
const NEAR_LIMIT_HEADROOM_SHARE = 0.2

type UsageStanding = NonNullable<AttributedUsageLimitsResult['memberUsage']>

function isNearLimit(usage: UsageStanding | undefined): boolean {
  if (!usage || usage.limit === null) return false
  const headroom = usage.limit - usage.currentUsage
  return headroom < Math.max(NEAR_LIMIT_HEADROOM_FLOOR_USD, usage.limit * NEAR_LIMIT_HEADROOM_SHARE)
}

/**
 * How long an admission may be served from cache: the full gate TTL while
 * every standing (the payer's, the acting member's or the workspace budget's)
 * has ample headroom,
 * otherwise {@link NEAR_LIMIT_USAGE_GATE_TTL_MS}. An admission that carries no
 * figures (billing off) has no limit to approach.
 */
export function usageAdmissionTtlMs(...standings: Array<UsageStanding | undefined>): number {
  return standings.some(isNearLimit) ? NEAR_LIMIT_USAGE_GATE_TTL_MS : USAGE_GATE_TTL_MS
}

/**
 * How long a coalesced usage read may take before its callers give up on it. The read's cost is
 * its ledger aggregates, each of which the database ends at
 * {@link USAGE_LEDGER_STATEMENT_TIMEOUT_MS}; at most two run in sequence (the payer's usage,
 * then a member's cap or a workspace budget), and the remainder is a few indexed lookups and the connection waits
 * around them. The singleflight default of 30 s exists to bound a hung producer, and a slow
 * aggregate is not a hung one: given up on early, it keeps running detached while every joined
 * caller fails and the next caller starts a second one alongside it. Sized from the statement
 * bound so the database always ends the aggregates first, and the gate only gives up on a
 * connection that never answers.
 */
export const USAGE_GATE_SETTLE_TIMEOUT_MS = 2 * USAGE_LEDGER_STATEMENT_TIMEOUT_MS + 15_000

/**
 * Recent gate answers, admitted and refused, with `LRUCache` supplying the TTL
 * and the size bound. Each entry point decides which of them it may serve.
 */
const gateCache = new LRUCache<string, AttributedUsageLimitsResult>({
  max: 10_000,
  ttl: USAGE_GATE_TTL_MS,
})

/**
 * The gate depends on who pays, for which period (and how that period was
 * derived), under which plan, which member acts, and in which workspace: the
 * payer pool, its limit, the per-member cap and a workspace's credit budget are
 * all part of the answer, so a refusal in one workspace is never served in
 * another.
 */
function gateKey(attribution: BillingAttributionSnapshot): string {
  const subscription = attribution.payerSubscription
  return [
    attribution.billingEntity.type,
    attribution.billingEntity.id,
    attribution.billingPeriod.start,
    attribution.billingPeriod.end,
    attribution.billingPeriod.source ?? '',
    attribution.billedAccountUserId,
    attribution.actorUserId,
    attribution.workspaceId ?? '',
    subscription?.id ?? '',
    subscription?.plan ?? '',
    subscription?.status ?? '',
    subscription?.seats ?? '',
  ].join(':')
}

/**
 * Milliseconds until the workspace budget month this answer was judged in ends: a budget's
 * standing resets with its month, so a refusal must not outlive it.
 */
function untilBudgetMonthEnds(attribution: BillingAttributionSnapshot): number {
  const month = resolveBudgetMonth({
    start: new Date(attribution.billingPeriod.start),
    end: new Date(attribution.billingPeriod.end),
    ...(attribution.billingPeriod.source ? { source: attribution.billingPeriod.source } : {}),
  })
  return month.end.getTime() - Date.now()
}

/**
 * Serves a cached answer the caller accepts, otherwise reads the gate.
 *
 * `cacheRefusals` governs both directions: a caller that must re-read refusals
 * also never stores one, so a refusal read on the search path never reaches
 * ingestion. The usage read fails closed (a ledger error comes back as
 * exceeded), which makes that the only way a search-path outage stays out of
 * the cache. A read that throws writes nothing.
 *
 * `coalesceLocally` collapses concurrent misses onto one ledger read and bounds
 * a hung read at {@link USAGE_GATE_SETTLE_TIMEOUT_MS}. The write stays on the
 * value this caller received, so a producer that timed out and later resolved
 * cannot overwrite a fresher answer. An admission is stored for
 * {@link usageAdmissionTtlMs}, a refusal for the full TTL, and neither past the end of the
 * workspace budget month it was judged in.
 *
 * There is deliberately no invalidator: usage and limit changes land in other
 * processes (execution workers, Stripe webhooks), so the TTL is the real bound.
 */
async function checkUsageLimitsThroughCache(
  attribution: BillingAttributionSnapshot,
  cacheRefusals: boolean
): Promise<AttributedUsageLimitsResult> {
  const key = gateKey(attribution)
  const cached = gateCache.get(key)
  if (cached !== undefined && (cacheRefusals || !cached.isExceeded)) return cached

  const result = await coalesceLocally(
    `usage-gate:${key}`,
    () => checkAttributedUsageLimits(attribution),
    USAGE_GATE_SETTLE_TIMEOUT_MS
  )
  if (cacheRefusals || !result.isExceeded) {
    const ttl = Math.min(
      result.isExceeded
        ? USAGE_GATE_TTL_MS
        : usageAdmissionTtlMs(result.payerUsage, result.memberUsage, result.workspaceUsage),
      result.workspaceUsage ? untilBudgetMonthEnds(attribution) : Number.POSITIVE_INFINITY
    )
    if (ttl > 0) gateCache.set(key, result, { ttl })
  }
  return result
}

/**
 * {@link checkAttributedUsageLimits} for background ingestion. Serves admitted
 * and refused answers alike: nothing on this path has a person waiting for a
 * raised limit to apply, so a refused payer waits at most the TTL.
 */
export function checkIngestionUsageLimits(
  attribution: BillingAttributionSnapshot
): Promise<AttributedUsageLimitsResult> {
  return checkUsageLimitsThroughCache(attribution, true)
}

/**
 * {@link checkAttributedUsageLimits} for knowledge search. Serves only a cached
 * admission: a refusal is always re-read, so a payer who just raised their limit
 * or upgraded is never held behind a cached block while they wait on a search.
 * Every other interactive caller (uploads, the settings surfaces) keeps reading
 * the gate fresh.
 */
export function checkSearchUsageLimits(
  attribution: BillingAttributionSnapshot
): Promise<AttributedUsageLimitsResult> {
  return checkUsageLimitsThroughCache(attribution, false)
}

/**
 * {@link checkAttributedUsageLimits} for the execution path, the highest-volume
 * reader of the gate. Same policy as search: only an admission is served from
 * cache, so a raised limit applies on the next run. The admission's usage figure
 * is up to one TTL stale, which widens the execution-slot reservation headroom
 * by that much and no more.
 */
export function checkExecutionUsageLimits(
  attribution: BillingAttributionSnapshot
): Promise<AttributedUsageLimitsResult> {
  return checkUsageLimitsThroughCache(attribution, false)
}

/** Drops every cached gate answer. Test seam; never called in production code. */
export function resetUsageGateCache(): void {
  gateCache.clear()
}
