import { db } from '@sim/db'
import { organization, subscription, subscriptionSponsorship, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { and, desc, eq, getTableColumns, inArray } from 'drizzle-orm'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { getHighestPriorityPersonalSubscription } from '@/lib/billing/core/subscription'
import { ensureUserStatsExists } from '@/lib/billing/core/usage'
import {
  COPILOT_USAGE_SOURCES,
  getBillingPeriodUsageCost,
  getBillingPeriodUsageCostWithSourceSubset,
} from '@/lib/billing/core/usage-log'
import { computeWeeklyRefreshConsumed } from '@/lib/billing/credits/weekly-refresh'
import {
  getPlanWeeklyRefreshDollars,
  isEnterprise,
  isPaid,
  isPro,
  isTeam,
} from '@/lib/billing/plan-helpers'
import { type BillingPolicySponsorship, billingPolicy } from '@/lib/billing/subscriptions/policy'
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  getFreeTierAllowance,
  getFreeTierLimit,
  getOrgIncludedUsageDollars,
  getPerUserMinimumLimit,
  getPlanPricing,
  getSubscriptionWeeklyRefreshDollars,
  hasPaidSubscriptionStatus,
  type OrgAllowanceInput,
  resolveBillingInterval,
} from '@/lib/billing/subscriptions/utils'
import { Decimal, toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import type { DbClient, DbOrTx } from '@/lib/db/types'

const logger = createLogger('Billing')

interface GetOrganizationSubscriptionOptions {
  onError?: 'return-null' | 'throw'
  /** Primary/replica client or a caller-owned enforcement transaction. */
  executor?: DbClient | DbOrTx
  /** Row-lock the selected entitlement inside a caller-owned transaction. */
  forUpdate?: boolean
}

/** Each listed organization's entitled subscriptions with their sponsorship, newest first. */
function selectEntitledOrganizationSubscriptions(
  executor: DbClient | DbOrTx,
  organizationIds: string[]
) {
  return executor
    .select({ ...getTableColumns(subscription), sponsorship: subscriptionSponsorship })
    .from(subscription)
    .leftJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(
      and(
        inArray(subscription.referenceId, organizationIds),
        inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
    .orderBy(desc(subscription.periodStart), desc(subscription.id))
}

/**
 * Get the organization's subscription row when its status is one of
 * `ENTITLED_SUBSCRIPTION_STATUSES` (includes `past_due`). Use this
 * when making billing-side decisions (overage math, limit reads,
 * webhooks) where `past_due` still counts as an active paid tenant.
 * For product-access gating use `getOrganizationSubscriptionUsable`
 * (from `core/subscription.ts`), which excludes `past_due`.
 * Returns `null` when there is no entitled sub. The row carries its `sponsorship` record (null
 * when it was never sponsored), so `billingPolicy(row, row.sponsorship)` needs no other read.
 *
 * Enforcement and webhook callers must read the primary. They may pass a
 * caller-owned primary transaction when the subscription must be revalidated
 * and row-locked with another mutation.
 */
export async function getOrganizationSubscription(
  organizationId: string,
  options: GetOrganizationSubscriptionOptions = {}
) {
  const { onError = 'return-null', executor = db, forUpdate = false } = options
  try {
    const query = selectEntitledOrganizationSubscriptions(executor, [organizationId]).limit(1)
    const orgSubs = forUpdate ? await query.for('update', { of: subscription }) : await query

    return orgSubs.length > 0 ? orgSubs[0] : null
  } catch (error) {
    logger.error('Error getting organization subscription', { error, organizationId })
    if (onError === 'throw') {
      throw error
    }
    return null
  }
}

/** Organizations one batched lookup reads per statement: bounds its bind parameters. */
const ORGANIZATION_SUBSCRIPTION_CHUNK_SIZE = 1_000

type OrganizationSubscription = NonNullable<Awaited<ReturnType<typeof getOrganizationSubscription>>>

/**
 * {@link getOrganizationSubscription} for many organizations, one statement per
 * {@link ORGANIZATION_SUBSCRIPTION_CHUNK_SIZE}, keyed by organization id: each one's newest
 * entitled subscription, or `null`. Every organization maps to `null` when the read fails under
 * the default `onError`.
 */
export async function getOrganizationSubscriptionsByIds(
  organizationIds: readonly string[],
  options: Pick<GetOrganizationSubscriptionOptions, 'onError' | 'executor'> = {}
): Promise<Map<string, OrganizationSubscription | null>> {
  const { onError = 'return-null', executor = db } = options
  const byOrganization = new Map<string, OrganizationSubscription | null>(
    organizationIds.map((id) => [id, null])
  )
  if (byOrganization.size === 0) return byOrganization
  const ids = [...byOrganization.keys()]
  try {
    for (const chunk of chunkArray(ids, ORGANIZATION_SUBSCRIPTION_CHUNK_SIZE)) {
      const rows = await selectEntitledOrganizationSubscriptions(executor, chunk)
      for (const row of rows) {
        if (!byOrganization.get(row.referenceId)) byOrganization.set(row.referenceId, row)
      }
    }
    return byOrganization
  } catch (error) {
    logger.error('Error getting organization subscriptions', { error, organizationIds: ids })
    if (onError === 'throw') {
      throw error
    }
    return new Map(ids.map((id) => [id, null]))
  }
}

/**
 * BILLING MODEL:
 * 1. User purchases $20 Pro plan → Gets charged $20 immediately via Stripe subscription
 * 2. User uses $15 during the month → No additional charge (covered by $20)
 * 3. User uses $35 during the month → Gets charged $15 overage at month end
 * 4. Usage resets, next month they pay $20 again + any overages
 */

/**
 * Check if a subscription is scoped to an organization by looking up its
 * `referenceId` in the organization table. This is the authoritative
 * answer — the plan name alone is unreliable because a team plan can be
 * transiently user-referenced between checkout and webhook re-homing.
 * (The converse cannot happen: org-referenced subscriptions only ever
 * hold Team or Enterprise plans, enforced at checkout authorization and
 * in the Stripe plan sync.)
 *
 * Use this in server contexts (webhooks, jobs) where we only have the
 * subscription row, not a user perspective. If you do have a user id,
 * `isOrgScopedSubscription(sub, userId)` is cheaper and equally correct.
 */
export async function isSubscriptionOrgScoped(sub: { referenceId: string }): Promise<boolean> {
  const rows = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, sub.referenceId))
    .limit(1)
  return rows.length > 0
}

/**
 * Compute an org's overage amount from an already-fetched pooled ledger sum.
 * Internally performs one weekly-refresh DB read to subtract refresh credits;
 * callers pass the org-attributed ledger usage for the period (threshold
 * billing passes the current period; cycle close passes the closed period).
 * All callers route through this to keep the overage math in one place.
 */
export async function computeOrgOverageAmount(params: {
  subscription: OrgAllowanceInput & { plan: string | null; seats: number | null }
  periodStart: Date | null
  periodEnd: Date | null
  organizationId: string
  pooledLedgerUsage: number
  /** The period's included usage when it differs from the subscription's current one. */
  includedUsage?: number
}): Promise<{
  effectiveUsage: number
  baseSubscriptionAmount: number
  weeklyRefreshDeduction: number
  totalOverage: number
}> {
  const totalUsage = params.pooledLedgerUsage

  let weeklyRefreshDeduction = 0
  const { plan, seats } = params.subscription
  const weeklyRefreshDollars = getPlanWeeklyRefreshDollars(plan)
  if (weeklyRefreshDollars > 0 && params.periodStart) {
    weeklyRefreshDeduction = await computeWeeklyRefreshConsumed({
      billingEntity: { type: 'organization', id: params.organizationId },
      periodStart: params.periodStart,
      periodEnd: params.periodEnd ?? null,
      weeklyRefreshDollars,
      seats: seats || 1,
    })
  }

  const effectiveUsage = Math.max(0, totalUsage - weeklyRefreshDeduction)
  const baseSubscriptionAmount =
    params.includedUsage ?? getOrgIncludedUsageDollars(params.subscription)
  const totalOverage = Math.max(0, effectiveUsage - baseSubscriptionAmount)

  return { effectiveUsage, baseSubscriptionAmount, weeklyRefreshDeduction, totalOverage }
}

/**
 * Calculate overage amount for a subscription
 * Shared logic between invoice.finalized and customer.subscription.deleted handlers
 */
export async function calculateSubscriptionOverage(
  sub: {
    id: string
    plan: string | null
    referenceId: string
    seats?: number | null
    metadata?: unknown
    billingInterval?: string | null
    periodStart?: Date | null
    periodEnd?: Date | null
    trialEnd?: Date | null
    allowancePeriodStart?: Date | null
    allowanceSeatMonths?: number | string | null
    /** The subscription's sponsorship record, or null when it was never sponsored. */
    sponsorship: BillingPolicySponsorship | null
  },
  options: {
    /**
     * Measure a sponsored Team's usage past its allowance instead of returning 0: it is never
     * invoiced, but the caller spends prepaid credit on it.
     */
    measureCreditFunded?: boolean
  } = {}
): Promise<number> {
  const { overage } = billingPolicy(sub, sub.sponsorship)
  if (overage === 'none' || (overage === 'credit' && !options.measureCreditFunded)) {
    logger.info('Plan has no overages', {
      subscriptionId: sub.id,
      plan: sub.plan,
    })
    return 0
  }

  // A trial period owes nothing: its usage is capped at the trial allowance.
  if (sub.trialEnd && sub.periodEnd && sub.periodEnd.getTime() <= sub.trialEnd.getTime()) return 0

  let totalOverageDecimal = new Decimal(0)

  const isOrgScoped = await isSubscriptionOrgScoped(sub)

  if (isOrgScoped) {
    const ledgerUsage =
      sub.periodStart && sub.periodEnd
        ? await getBillingPeriodUsageCost(
            { type: 'organization', id: sub.referenceId },
            { start: sub.periodStart, end: sub.periodEnd }
          )
        : 0

    const { totalOverage, effectiveUsage, baseSubscriptionAmount } = await computeOrgOverageAmount({
      subscription: { ...sub, seats: sub.seats ?? null },
      periodStart: sub.periodStart ?? null,
      periodEnd: sub.periodEnd ?? null,
      organizationId: sub.referenceId,
      pooledLedgerUsage: ledgerUsage,
    })

    totalOverageDecimal = toDecimal(totalOverage)

    logger.info('Calculated org-scoped overage', {
      subscriptionId: sub.id,
      plan: sub.plan,
      ledgerUsage,
      effectiveUsage,
      baseSubscriptionAmount,
      totalOverage,
    })
  } else {
    // Ledger sums are read for the exact reference user (not via
    // `getUserCurrentUsage`). Priority lookup prefers org over personal within
    // tier, so during a cancel-at-period-end grace window it would return
    // pooled org usage instead of this user's personal period — overbilling
    // the final personal invoice. Ledger entity stamps already attribute
    // post-org-join usage to the org, so the personal sum excludes it.
    const ledgerUsage =
      sub.periodStart && sub.periodEnd
        ? await getBillingPeriodUsageCost(
            { type: 'user', id: sub.referenceId },
            { start: sub.periodStart, end: sub.periodEnd }
          )
        : 0

    let weeklyRefreshDeduction = 0
    if (isPro(sub.plan)) {
      const weeklyRefreshDollars = getPlanWeeklyRefreshDollars(sub.plan)
      if (weeklyRefreshDollars > 0 && sub.periodStart) {
        weeklyRefreshDeduction = await computeWeeklyRefreshConsumed({
          billingEntity: { type: 'user', id: sub.referenceId },
          periodStart: sub.periodStart,
          periodEnd: sub.periodEnd ?? null,
          weeklyRefreshDollars,
        })
      }
    }

    const { basePrice } = getPlanPricing(sub)
    totalOverageDecimal = Decimal.max(
      0,
      toDecimal(ledgerUsage).minus(toDecimal(weeklyRefreshDeduction)).minus(basePrice)
    )

    logger.info('Calculated personal overage', {
      subscriptionId: sub.id,
      plan: sub.plan || 'free',
      ledgerUsage,
      weeklyRefreshDeduction,
      basePrice,
      totalOverage: toNumber(totalOverageDecimal),
    })
  }

  return toNumber(totalOverageDecimal)
}

interface PersonalBillingSummaryOptions {
  /**
   * `throw` surfaces a failed read, for a caller that must not mistake it for a free plan. The
   * default reports the free summary.
   */
  onError?: 'return-default' | 'throw'
}

/**
 * Returns billing data for the exact personal payer only. Organization
 * memberships never participate in subscription, usage, credit, or blocked
 * status resolution.
 */
export async function getPersonalBillingSummary(
  userId: string,
  executor: DbClient = db,
  options: PersonalBillingSummaryOptions = {}
) {
  const { onError = 'return-default' } = options
  try {
    await ensureUserStatsExists(userId)

    const [personalSubscription, statsRows] = await Promise.all([
      getHighestPriorityPersonalSubscription(userId, {
        executor,
        onError: onError === 'throw' ? 'throw' : 'return-null',
      }),
      db
        .select({
          currentUsageLimit: userStats.currentUsageLimit,
          lastPeriodCost: userStats.lastPeriodCost,
          lastPeriodCopilotCost: userStats.lastPeriodCopilotCost,
          creditBalance: userStats.creditBalance,
          billingBlocked: userStats.billingBlocked,
          billingBlockedReason: userStats.billingBlockedReason,
          freeTierEligible: userStats.freeTierEligible,
        })
        .from(userStats)
        .where(eq(userStats.userId, userId))
        .limit(1),
    ])

    const stats = statsRows[0]
    if (!stats) {
      throw new Error(`User stats not found for userId: ${userId}`)
    }

    const plan = personalSubscription?.plan ?? 'free'
    const billingPeriod =
      personalSubscription?.periodStart && personalSubscription.periodEnd
        ? { start: personalSubscription.periodStart, end: personalSubscription.periodEnd }
        : defaultBillingPeriod()
    const { total: ledgerUsage, subset: copilotLedgerUsage } =
      await getBillingPeriodUsageCostWithSourceSubset(
        { type: 'user', id: userId },
        billingPeriod,
        COPILOT_USAGE_SOURCES,
        executor
      )

    const currentUsage = toDecimal(ledgerUsage)

    let refreshDeduction = 0
    if (
      personalSubscription &&
      isPaid(plan) &&
      hasPaidSubscriptionStatus(personalSubscription.status) &&
      personalSubscription.periodStart
    ) {
      const weeklyRefreshDollars = getSubscriptionWeeklyRefreshDollars(personalSubscription)
      if (weeklyRefreshDollars > 0) {
        refreshDeduction = await computeWeeklyRefreshConsumed(
          {
            billingEntity: { type: 'user', id: userId },
            periodStart: personalSubscription.periodStart,
            periodEnd: personalSubscription.periodEnd ?? null,
            weeklyRefreshDollars,
          },
          executor
        )
      }
    }

    const effectiveCurrentUsage = Math.max(0, toNumber(currentUsage) - refreshDeduction)
    const usageLimit = stats.currentUsageLimit
      ? toNumber(toDecimal(stats.currentUsageLimit))
      : getFreeTierAllowance(stats.freeTierEligible)
    const percentUsed = usageLimit > 0 ? (effectiveCurrentUsage / usageLimit) * 100 : 0
    const isExceeded = effectiveCurrentUsage >= usageLimit
    const isWarning = !isExceeded && percentUsed >= 80
    const daysRemaining = personalSubscription?.periodEnd
      ? Math.max(
          0,
          Math.ceil((personalSubscription.periodEnd.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
        )
      : 0
    const hasPaidEntitlement = hasPaidSubscriptionStatus(personalSubscription?.status)
    const billingBlocked = Boolean(stats.billingBlocked)

    return {
      type: 'individual' as const,
      plan,
      currentUsage: effectiveCurrentUsage,
      usageLimit,
      percentUsed,
      isWarning,
      isExceeded,
      daysRemaining,
      creditBalance: toNumber(toDecimal(stats.creditBalance)),
      includedUsage: getPerUserMinimumLimit(personalSubscription, stats.freeTierEligible),
      billingInterval: resolveBillingInterval(personalSubscription),
      isPaid: hasPaidEntitlement && isPaid(plan),
      isPro: hasPaidEntitlement && isPro(plan),
      isTeam: hasPaidEntitlement && isTeam(plan),
      isEnterprise: hasPaidEntitlement && isEnterprise(plan),
      isOrgScoped: false,
      organizationId: null,
      status: personalSubscription?.status ?? null,
      seats: personalSubscription?.seats ?? null,
      metadata: personalSubscription?.metadata ?? null,
      stripeSubscriptionId: personalSubscription?.stripeSubscriptionId ?? null,
      periodEnd: personalSubscription?.periodEnd ?? null,
      cancelAtPeriodEnd: personalSubscription?.cancelAtPeriodEnd ?? false,
      billingBlocked,
      billingBlockedReason: billingBlocked ? (stats.billingBlockedReason ?? null) : null,
      blockedByOrgOwner: false,
      usage: {
        current: effectiveCurrentUsage,
        limit: usageLimit,
        percentUsed,
        isWarning,
        isExceeded,
        billingPeriodStart: personalSubscription?.periodStart ?? null,
        billingPeriodEnd: personalSubscription?.periodEnd ?? null,
        lastPeriodCost: toNumber(toDecimal(stats.lastPeriodCost)),
        lastPeriodCopilotCost: toNumber(toDecimal(stats.lastPeriodCopilotCost)),
        daysRemaining,
        copilotCost: copilotLedgerUsage,
      },
    }
  } catch (error) {
    logger.error('Failed to get personal billing summary', { userId, error })
    if (onError === 'throw') throw error
    return {
      ...getDefaultBillingSummary('individual'),
      cancelAtPeriodEnd: false,
      billingBlocked: false,
      billingBlockedReason: null,
      blockedByOrgOwner: false,
    }
  }
}

/**
 * Get default billing summary for error cases
 */
function getDefaultBillingSummary(type: 'individual' | 'organization') {
  const freeTierLimit = getFreeTierLimit()
  return {
    type,
    plan: 'free',
    currentUsage: 0,
    usageLimit: freeTierLimit,
    percentUsed: 0,
    isWarning: false,
    isExceeded: false,
    daysRemaining: 0,
    creditBalance: 0,
    includedUsage: 0,
    billingInterval: 'month' as const,
    // Subscription details
    isPaid: false,
    isPro: false,
    isTeam: false,
    isEnterprise: false,
    isOrgScoped: false,
    organizationId: null,
    status: null,
    seats: null,
    metadata: null,
    stripeSubscriptionId: null,
    periodEnd: null,
    // Usage details
    usage: {
      current: 0,
      limit: freeTierLimit,
      percentUsed: 0,
      isWarning: false,
      isExceeded: false,
      billingPeriodStart: null,
      billingPeriodEnd: null,
      lastPeriodCost: 0,
      lastPeriodCopilotCost: 0,
      daysRemaining: 0,
      copilotCost: 0,
    },
  }
}
