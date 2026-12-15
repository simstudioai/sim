import { db, dbReplica } from '@sim/db'
import {
  enterpriseSeatTrueUp,
  organization,
  subscriptionSponsorship,
  subscription as subscriptionTable,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, getPostgresErrorCode } from '@sim/utils/errors'
import { and, desc, eq, getTableColumns, gt, isNull } from 'drizzle-orm'
import { defineAuthorizedOrganizationBillingUseCase } from '@/lib/billing/application/organization-billing/authorized-organization-billing-use-case'
import { organizationBillingOperations } from '@/lib/billing/application/organization-billing/operations'
import { computePooledOrgUsage } from '@/lib/billing/calculations/usage-monitor'
import { BILLING_SUMMARY_USAGE_BUDGET_MS } from '@/lib/billing/constants'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import {
  getOrganizationBillingBlockState,
  getUpgradeWorkspaceId,
} from '@/lib/billing/core/payer-context'
import {
  type ResolvedUsagePeriod,
  resolveSubscriptionUsagePeriodOrDefault,
} from '@/lib/billing/core/reporting-period'
import type { UsageLimitSubscription } from '@/lib/billing/core/usage'
import { isPaid } from '@/lib/billing/plan-helpers'
import { billingPolicy, sponsoredSeatCount } from '@/lib/billing/subscriptions/policy'
import {
  type EnterpriseSelfServeTerms,
  getEffectiveSeats,
  getEnterpriseSelfServeTerms,
  getOrgIncludedUsageDollars,
  resolveBillingInterval,
} from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { DeadlineExceededError, withinDeadline } from '@/lib/core/utils/deadline'
import { isTimeoutOrTransientDatabaseReadError } from '@/lib/db/read-retry'

const logger = createLogger('OrganizationBillingSummary')

export interface OrganizationBillingSummaryInput {
  organizationId: string
}

export interface OrganizationBillingSummaryResult {
  organizationId: string
  subscriptionState: 'active' | 'free' | 'lapsed'
  subscriptionPlan: string
  subscriptionStatus: string | null
  creditBalance: number
  billingInterval: 'month' | 'year'
  cancelAtPeriodEnd: boolean
  totalSeats: number
  /** Null when the period's usage was not read within {@link BILLING_SUMMARY_USAGE_BUDGET_MS}. */
  totalCurrentUsage: number | null
  totalUsageLimit: number
  minimumBillingAmount: number
  billingPeriodEnd: string | null
  billingBlocked: boolean
  billingBlockedReason: 'payment_failed' | 'dispute' | null
  blockedByOrgOwner: boolean
  upgradeWorkspaceId: string | null
  userRole: 'admin' | 'owner'
  /** Whether a live sponsorship governs the organization now; false once it ended or continued. */
  sponsored: boolean
  /** The contract terms when the organization's Enterprise contract is self-serve, else null. */
  enterpriseSelfServe:
    | (EnterpriseSelfServeTerms & {
        /** The most seats past the contract so far in the open true-up window. */
        peakExtraSeats: number
      })
    | null
}

/**
 * The open true-up window's peak seats past the contract and the rate it bills them at, or null
 * before its first sample.
 */
async function getOpenTrueUpWindow(subscriptionId: string) {
  const [window] = await dbReplica
    .select({
      peakExtraSeats: enterpriseSeatTrueUp.peakExtraSeats,
      seatPriceCents: enterpriseSeatTrueUp.seatPriceCents,
    })
    .from(enterpriseSeatTrueUp)
    .where(
      and(
        eq(enterpriseSeatTrueUp.subscriptionId, subscriptionId),
        isNull(enterpriseSeatTrueUp.billedAt),
        // A closed window awaiting the hourly sweep is not the open one.
        gt(enterpriseSeatTrueUp.windowEnd, new Date())
      )
    )
    .orderBy(desc(enterpriseSeatTrueUp.windowStart))
    .limit(1)
  return window ?? null
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * The organization's pooled usage for the period, as the usage gate reads it, or `null` when it
 * is not read within {@link BILLING_SUMMARY_USAGE_BUDGET_MS}. Usage is the only figure here that
 * sums the ledger, so a payer too large to sum in time, or a transient database failure, costs
 * the summary this one figure instead of failing it.
 */
async function readPooledUsageWithinBudget(
  organizationId: string,
  subscription: UsageLimitSubscription,
  billingPeriod: ResolvedUsagePeriod
): Promise<number | null> {
  try {
    const usage = await withinDeadline(
      () =>
        computePooledOrgUsage(
          organizationId,
          subscription,
          billingPeriod,
          BILLING_SUMMARY_USAGE_BUDGET_MS
        ),
      Date.now() + BILLING_SUMMARY_USAGE_BUDGET_MS
    )
    // A plain ledger sum can net below zero; the summary has always shown that as no usage.
    return Math.max(0, usage)
  } catch (error) {
    if (
      !(error instanceof DeadlineExceededError) &&
      !isTimeoutOrTransientDatabaseReadError(error)
    ) {
      throw error
    }
    logger.warn('Organization usage was not read within the billing summary budget', {
      organizationId,
      code: getPostgresErrorCode(error),
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Returns only the payer state rendered above the fold on Organization Billing.
 * Member pages, invitation counts, member ledgers, and limit aggregates remain on
 * their dedicated surfaces instead of delaying this navigation-critical response.
 */
export const getOrganizationBillingSummary = defineAuthorizedOrganizationBillingUseCase({
  operation: organizationBillingOperations.read,
  organizationId: (input: OrganizationBillingSummaryInput) => input.organizationId,
  async execute({ context }): Promise<OrganizationBillingSummaryResult> {
    const { organizationId, actorUserId, userRole } = context
    const [
      organizationRows,
      entitledSubscription,
      latestSubscriptionRows,
      billingStatus,
      upgradeWorkspaceId,
      governing,
    ] = await Promise.all([
      db
        .select({
          id: organization.id,
          orgUsageLimit: organization.orgUsageLimit,
          creditBalance: organization.creditBalance,
        })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .limit(1),
      getOrganizationSubscription(organizationId, {
        executor: db,
        onError: 'throw',
      }),
      db
        .select({ ...getTableColumns(subscriptionTable), sponsorship: subscriptionSponsorship })
        .from(subscriptionTable)
        .leftJoin(
          subscriptionSponsorship,
          eq(subscriptionSponsorship.subscriptionId, subscriptionTable.id)
        )
        .where(eq(subscriptionTable.referenceId, organizationId))
        .orderBy(desc(subscriptionTable.periodStart), desc(subscriptionTable.id))
        .limit(1),
      getOrganizationBillingBlockState(organizationId, actorUserId, db),
      getUpgradeWorkspaceId({ type: 'organization', id: organizationId }, db),
      // A sponsorship governs only while it is live: never an ended or continued one.
      getOrganizationBillingPolicy(db, organizationId),
    ])

    const organizationRecord = organizationRows[0]
    if (!organizationRecord) {
      throw new OrchestrationError('not_found', 'Organization not found')
    }

    const latestSubscription = latestSubscriptionRows[0] ?? null
    const activeSubscription =
      entitledSubscription && isPaid(entitledSubscription.plan) ? entitledSubscription : null
    const freeSubscription =
      entitledSubscription && !isPaid(entitledSubscription.plan) ? entitledSubscription : null
    const lapsedSubscription =
      !entitledSubscription && latestSubscription && isPaid(latestSubscription.plan)
        ? latestSubscription
        : null
    const displayedSubscription = activeSubscription ?? freeSubscription ?? lapsedSubscription
    const subscriptionState = activeSubscription ? 'active' : lapsedSubscription ? 'lapsed' : 'free'
    const billingPeriod = entitledSubscription
      ? resolveSubscriptionUsagePeriodOrDefault(entitledSubscription)
      : null

    const totalSeats = entitledSubscription ? getEffectiveSeats(entitledSubscription) : 0
    const configuredLimit =
      entitledSubscription && organizationRecord.orgUsageLimit
        ? toNumber(toDecimal(organizationRecord.orgUsageLimit))
        : null
    const selfServeTerms = entitledSubscription
      ? getEnterpriseSelfServeTerms(entitledSubscription)
      : null
    const [totalCurrentUsage, openWindow] = await Promise.all([
      entitledSubscription && billingPeriod
        ? readPooledUsageWithinBudget(organizationId, entitledSubscription, billingPeriod)
        : 0,
      entitledSubscription && selfServeTerms ? getOpenTrueUpWindow(entitledSubscription.id) : null,
    ])
    // The open window bills at the rate it opened with, which a mid-window change does not move.
    const enterpriseSelfServe = selfServeTerms
      ? {
          ...selfServeTerms,
          seatPriceCents: openWindow?.seatPriceCents ?? selfServeTerms.seatPriceCents,
          peakExtraSeats: openWindow?.peakExtraSeats ?? 0,
        }
      : null
    // A hard-capped subscription (contract Enterprise or sponsored pilot) includes exactly its
    // configured limit; a sponsored Team includes its allowance, and its credit sits on top.
    const minimumBillingAmount = !entitledSubscription
      ? 0
      : billingPolicy(entitledSubscription, entitledSubscription.sponsorship).enterprise ===
          'contract'
        ? (configuredLimit ?? 0)
        : getOrgIncludedUsageDollars({
            ...entitledSubscription,
            seats:
              sponsoredSeatCount(entitledSubscription, entitledSubscription.sponsorship) ??
              entitledSubscription.seats,
          })
    const totalUsageLimit =
      configuredLimit === null
        ? minimumBillingAmount
        : Math.max(configuredLimit, minimumBillingAmount)
    return {
      organizationId,
      subscriptionState,
      subscriptionPlan: displayedSubscription?.plan ?? 'free',
      subscriptionStatus: displayedSubscription?.status ?? null,
      creditBalance: toNumber(toDecimal(organizationRecord.creditBalance)),
      billingInterval: resolveBillingInterval(displayedSubscription),
      cancelAtPeriodEnd: displayedSubscription?.cancelAtPeriodEnd ?? false,
      totalSeats,
      totalCurrentUsage: totalCurrentUsage === null ? null : roundCurrency(totalCurrentUsage),
      totalUsageLimit: roundCurrency(totalUsageLimit),
      minimumBillingAmount: roundCurrency(minimumBillingAmount),
      billingPeriodEnd:
        (billingPeriod?.end ?? displayedSubscription?.periodEnd)?.toISOString() ?? null,
      ...billingStatus,
      upgradeWorkspaceId,
      userRole,
      sponsored: governing.policy.sponsorship !== null,
      enterpriseSelfServe,
    }
  },
})
