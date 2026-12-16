import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { LRUCache } from 'lru-cache'
import { checkUsageStatus } from '@/lib/billing/calculations/usage-monitor'
import {
  type AccountBillingDecision,
  type AttributedUsageLimitsResult,
  type BillingAttributionSnapshot,
  checkAccountBillingBlocks,
  checkAttributedUsageLimits,
  refreshAttributionPeriod,
  type UsageLimitScope,
} from '@/lib/billing/core/attribution'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { getHighestPriorityPersonalSubscription } from '@/lib/billing/core/plan'
import { resolveSubscriptionUsagePeriod } from '@/lib/billing/core/reporting-period'
import { readSpendHoldEpoch, reserveSpendHold } from '@/lib/billing/core/spend-holds'
import {
  checkExecutionUsageLimits,
  USAGE_GATE_SETTLE_TIMEOUT_MS,
  USAGE_GATE_TTL_MS,
  usageAdmissionTtlMs,
} from '@/lib/billing/core/usage-gate-cache'
import { isPaid } from '@/lib/billing/plan-helpers'
import type { UsageCapEnforcement } from '@/lib/billing/subscriptions/policy'
import { isTrialingSubscription } from '@/lib/billing/subscriptions/utils'
import type { UsageUpgradePayer } from '@/lib/billing/usage-upgrade'
import { coalesceLocally } from '@/lib/concurrency/singleflight'
import { isBillingEnabled, isHosted } from '@/lib/core/config/env-flags'
import { withinDeadline } from '@/lib/core/utils/deadline'

const logger = createLogger('MidRunUsage')

/**
 * A run's standing while it is under way, read through the execution usage gate:
 * - `exceeded`: the payer (or the actor's member cap or workspace budget) spent its limit; the run
 *   pauses with the upgrade card. A direct-v1 verdict carries the payer it read, so the card names
 *   that payer's plan rather than the actor's.
 * - `blocked`: the account is blocked (payment failed, dispute); the run is refused as a blocked
 *   account, never with the upgrade card.
 * - `unknown`: usage, or the payer's current period, could not be read. Admission fails closed
 *   on an unreadable ledger. Callers stop a `strict` payer's run on it (see
 *   {@link runCapEnforcement}), whose spend past the limit nothing pays for, and let any other
 *   payer's run continue: a database blip must not end a paying user's long run, and the next
 *   step or re-check reads again.
 */
export type MidRunUsageVerdict =
  | { status: 'within' }
  | {
      status: 'exceeded'
      scope?: AttributedUsageLimitsResult['scope']
      payer?: UsageUpgradePayer
    }
  | { status: 'blocked'; message?: string }
  | { status: 'unknown' }

interface MidRunUsageReadOptions {
  /**
   * Reads a `strict` payer's standing ({@link runCapEnforcement}) from the ledger rather than a
   * cached admission, for a caller that has just recorded a charge: such a payer is always near
   * its limit, and a cached admission would let that charge run past it unseen. Every other payer
   * keeps the cached admission.
   */
  uncachedForCappedPayer?: boolean
  /**
   * The run's hold for a `strict` payer's next call ({@link reserveSpendHold}). `amount` is read
   * as the hold is sent, so a call of the run's that settled during the ledger read is not held.
   */
  hold?: { holderId: string; amount: () => number }
}

/**
 * How a run's payer's limit is enforced mid-run, as admitted ({@link UsageCapEnforcement}). An
 * attributed run reads its payer subscription (an organization payer without one is free); a
 * direct-v1 decision records it, or, when minted before it did, whether the payer's overage was
 * billed, or before that only whether the payer had a subscription.
 */
export function runCapEnforcement(
  payer: BillingAttributionSnapshot | AccountBillingDecision
): UsageCapEnforcement {
  if ('payerSubscription' in payer) {
    const subscription = payer.payerSubscription
    if (subscription?.capEnforcement !== undefined) return subscription.capEnforcement
    // A snapshot minted before the field existed: a paid plan past its trial is left to
    // admission, and every other payer is capped.
    return subscription && isPaid(subscription.plan) && !isTrialingSubscription(subscription)
      ? 'none'
      : 'strict'
  }
  if (payer.payerCapEnforcement !== undefined) return payer.payerCapEnforcement
  const billed =
    payer.payerBillsOverage === undefined ? !!payer.payerSubscriptionId : payer.payerBillsOverage
  return billed ? 'none' : 'strict'
}

/**
 * How long a payer's current period stays cached for mid-run checks. Every model step settles a
 * cost callback that reads it; a subscription period change (rollover, anchor reset) reaches the
 * check within this long.
 */
const CURRENT_PERIOD_TTL_MS = 60 * 1000

const currentPeriodCache = new LRUCache<string, BillingAttributionSnapshot>({
  max: 10_000,
  ttl: CURRENT_PERIOD_TTL_MS,
})

function currentPeriodKey(attribution: BillingAttributionSnapshot): string {
  return [
    attribution.actorUserId,
    attribution.workspaceId ?? '',
    attribution.organizationId ?? '',
    attribution.billedAccountUserId,
  ].join(':')
}

/** The admitted payer's attribution for its current subscription period. */
async function currentAttribution(
  attribution: BillingAttributionSnapshot
): Promise<BillingAttributionSnapshot> {
  const key = currentPeriodKey(attribution)
  const cached = currentPeriodCache.get(key)
  // A cached period that has since ended is stale: the payer may already be in the next one.
  if (cached && !periodHasEnded(cached)) return cached
  const current = await refreshAttributionPeriod(attribution)
  currentPeriodCache.set(key, current)
  return current
}

/** Mirrors the cost callback's rollover gate: only a Stripe period rolls forward. */
function rollsIntoCurrentPeriod(period: { source?: string }): boolean {
  return period.source === 'stripe'
}

function periodHasEnded(attribution: BillingAttributionSnapshot): boolean {
  return Date.now() >= new Date(attribution.billingPeriod.end).getTime()
}

/**
 * The limit a run's not-yet-recorded spend takes it to, if any: the payer's pool, then the acting
 * member's cap or, in a workspace with a credit budget, that budget.
 */
function limitReachedWith(
  usage: AttributedUsageLimitsResult,
  unrecordedCost: number
): Exclude<UsageLimitScope, 'actor'> | undefined {
  // Without unrecorded spend the gate's own verdict stands, so callers that pass none are unchanged.
  if (unrecordedCost <= 0) return undefined
  const { payerUsage, memberUsage, workspaceUsage } = usage
  if (payerUsage && payerUsage.currentUsage + unrecordedCost >= payerUsage.limit) return 'payer'
  if (workspaceUsage && workspaceUsage.currentUsage + unrecordedCost >= workspaceUsage.limit) {
    return 'workspace'
  }
  if (
    memberUsage?.limit != null &&
    memberUsage.currentUsage + unrecordedCost >= memberUsage.limit
  ) {
    return 'member'
  }
  return undefined
}

/**
 * How many times a reservation reads the ledger before it gives up on other runs' releases landing
 * between its read and its hold. Each release bumps the payer's epoch, so a payer whose runs keep
 * finishing could otherwise stop a run that is well within its limit.
 */
const MAX_STALE_HOLD_READS = 4

async function readGateVerdict(
  attribution: BillingAttributionSnapshot,
  unrecordedCost: number,
  options: MidRunUsageReadOptions,
  staleReadsLeft = MAX_STALE_HOLD_READS
): Promise<MidRunUsageVerdict> {
  const capped = runCapEnforcement(attribution) === 'strict'
  const hold = capped ? options.hold : undefined
  let holdEpoch = '0'
  let usage: AttributedUsageLimitsResult
  try {
    if (hold) holdEpoch = await readSpendHoldEpoch(attribution.billingEntity)
    usage =
      options.uncachedForCappedPayer && capped
        ? await withinDeadline(
            () => checkAttributedUsageLimits(attribution),
            Date.now() + USAGE_GATE_SETTLE_TIMEOUT_MS
          )
        : await checkExecutionUsageLimits(attribution)
  } catch (error) {
    logger.warn('Mid-run usage read failed', {
      error: getErrorMessage(error),
    })
    return { status: 'unknown' }
  }
  if (!usage.isExceeded) {
    const scope = limitReachedWith(usage, unrecordedCost)
    if (scope) return { status: 'exceeded', scope }
    if (!hold || !usage.payerUsage) return { status: 'within' }
    const { currentUsage, limit } = usage.payerUsage
    let outcome: Awaited<ReturnType<typeof reserveSpendHold>>
    try {
      outcome = await reserveSpendHold(
        attribution.billingEntity,
        { holderId: hold.holderId, amount: hold.amount() },
        limit - currentUsage,
        holdEpoch
      )
    } catch (error) {
      logger.warn('Spend hold could not be reserved', { error: getErrorMessage(error) })
      return { status: 'unknown' }
    }
    // Another run recorded its spend and released its hold after this read: read both again.
    if (outcome === 'stale') {
      return staleReadsLeft > 1
        ? readGateVerdict(attribution, unrecordedCost, options, staleReadsLeft - 1)
        : { status: 'unknown' }
    }
    return outcome === 'granted' ? { status: 'within' } : { status: 'exceeded', scope: 'payer' }
  }
  if (usage.reason === 'billing_blocked') {
    return { status: 'blocked', ...(usage.message ? { message: usage.message } : {}) }
  }
  if (usage.reason === 'usage_unavailable') {
    logger.warn('Mid-run usage could not be read')
    return { status: 'unknown' }
  }
  return { status: 'exceeded', ...(usage.scope ? { scope: usage.scope } : {}) }
}

/**
 * Judges a run against the period its charges land in. A Stripe-period payer's charges roll into
 * whatever period the subscription is in now (a rollover or an early anchor reset included), so
 * such a run is judged against the payer's CURRENT period. A current period that cannot be read,
 * or that ends before its verdict is read, makes the verdict unknown, and the next callback judges
 * the next period. Any other payer's charges stay in the admitted
 * period (a reporting window, or the open default one), so that period is judged, even after it
 * ends.
 *
 * @param unrecordedCost - Spend the ledger does not hold yet, counted as recorded usage.
 */
export async function readMidRunUsageVerdict(
  attribution: BillingAttributionSnapshot,
  unrecordedCost = 0,
  options: MidRunUsageReadOptions = {}
): Promise<MidRunUsageVerdict> {
  if (!isHosted || !isBillingEnabled) return { status: 'within' }
  if (!rollsIntoCurrentPeriod(attribution.billingPeriod)) {
    return readGateVerdict(attribution, unrecordedCost, options)
  }
  let judged: BillingAttributionSnapshot
  try {
    judged = await currentAttribution(attribution)
  } catch (error) {
    logger.warn('Current billing period could not be read', {
      error: getErrorMessage(error),
    })
    return { status: 'unknown' }
  }
  if (periodHasEnded(judged)) return { status: 'unknown' }
  const verdict = await readGateVerdict(judged, unrecordedCost, options)
  // A period that ended during the read is judged at the next callback, which reloads it.
  return periodHasEnded(judged) ? { status: 'unknown' } : verdict
}

/**
 * Admitted direct-v1 verdicts, served for {@link usageAdmissionTtlMs} like
 * {@link checkExecutionUsageLimits} serves attributed ones: the worker re-validates a run on
 * every resume leg, and each uncached read sums the payer's ledger for the period. Only a
 * `within` verdict is stored, so a refusal or an unreadable ledger is always read again.
 */
const accountVerdictCache = new LRUCache<string, MidRunUsageVerdict>({
  max: 10_000,
  ttl: USAGE_GATE_TTL_MS,
})

/**
 * The same verdict for a direct-v1 run billed to an account decision rather than an attributed
 * payer, in the gate's order: a blocked actor or payer first, then the payer's spend. The payer
 * is the one saved in the decision at admission, never re-selected from the actor's current
 * memberships, and the period judged is the one its charges land in, as for attributed runs.
 * Whether {@link MidRunUsageReadOptions.uncachedForCappedPayer} applies is judged by the plan the
 * run was admitted with, as {@link runCapEnforcement} judges it.
 */
export async function readMidRunAccountUsageVerdict(
  decision: AccountBillingDecision,
  options: MidRunUsageReadOptions = {}
): Promise<MidRunUsageVerdict> {
  if (!isHosted || !isBillingEnabled) return { status: 'within' }
  try {
    const payer = decision.billingEntity
    const subscription =
      payer.type === 'organization'
        ? await getOrganizationSubscription(payer.id, { onError: 'throw' })
        : await getHighestPriorityPersonalSubscription(payer.id, { onError: 'throw' })
    const billingPeriod = rollsIntoCurrentPeriod(decision.billingPeriod)
      ? (resolveSubscriptionUsagePeriod(subscription) ?? {
          ...defaultBillingPeriod(),
          source: 'default' as const,
        })
      : {
          start: new Date(decision.billingPeriod.start),
          end: new Date(decision.billingPeriod.end),
          source: decision.billingPeriod.source ?? ('default' as const),
        }
    const key = [
      payer.type,
      payer.id,
      billingPeriod.start.toISOString(),
      billingPeriod.end.toISOString(),
      billingPeriod.source,
      decision.userId,
      subscription?.id ?? '',
      subscription?.plan ?? '',
      subscription?.status ?? '',
      subscription?.seats ?? '',
    ].join(':')
    const uncached =
      options.uncachedForCappedPayer === true && runCapEnforcement(decision) === 'strict'
    const cached = uncached ? undefined : accountVerdictCache.get(key)
    if (cached) return cached
    const block = await checkAccountBillingBlocks(decision)
    if (block.blocked) {
      return { status: 'blocked', ...(block.message ? { message: block.message } : {}) }
    }
    // An organization payer without a subscription stays organization-scoped on the free plan,
    // as `toUsageLimitSubscription` does for attributed runs, never the actor's personal ledger.
    const usageSubscription =
      subscription ??
      (payer.type === 'organization'
        ? {
            referenceId: payer.id,
            plan: 'free',
            status: null,
            seats: null,
            periodStart: billingPeriod.start,
            periodEnd: billingPeriod.end,
          }
        : null)
    const readUsage = () =>
      checkUsageStatus(decision.userId, usageSubscription, { billingEntity: payer, billingPeriod })
    // A shared in-flight read may have started before this caller's charge was recorded.
    const usage = uncached
      ? await withinDeadline(readUsage, Date.now() + USAGE_GATE_SETTLE_TIMEOUT_MS)
      : await coalesceLocally(
          `mid-run-account-usage:${key}`,
          readUsage,
          USAGE_GATE_SETTLE_TIMEOUT_MS
        )
    if (usage.unavailable) return { status: 'unknown' }
    if (usage.isExceeded) {
      return {
        status: 'exceeded',
        scope: 'payer',
        payer: { billingEntity: payer, payerSubscription: subscription },
      }
    }
    const within: MidRunUsageVerdict = { status: 'within' }
    accountVerdictCache.set(key, within, { ttl: usageAdmissionTtlMs(usage) })
    return within
  } catch (error) {
    logger.warn('Mid-run account usage read failed', {
      error: getErrorMessage(error),
    })
    return { status: 'unknown' }
  }
}

/** Drops every cached current period and account verdict. Test seam; never called in production code. */
export function resetMidRunUsageCaches(): void {
  currentPeriodCache.clear()
  accountVerdictCache.clear()
}
