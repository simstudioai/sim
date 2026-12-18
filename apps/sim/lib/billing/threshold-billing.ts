import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db, dbFor } from '@sim/db'
import { member, organization, subscription, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { and, eq, sql } from 'drizzle-orm'
import { BILLING_LOCK_TIMEOUT_MS, DEFAULT_OVERAGE_THRESHOLD } from '@/lib/billing/constants'
import { getEffectiveBillingStatus, isOrganizationBillingBlocked } from '@/lib/billing/core/access'
import { calculateSubscriptionOverage, computeOrgOverageAmount } from '@/lib/billing/core/billing'
import type { HighestPrioritySubscription } from '@/lib/billing/core/plan'
import {
  getHighestPriorityPersonalSubscription,
  getHighestPrioritySubscription,
  getOrganizationSubscriptionUsable,
} from '@/lib/billing/core/subscription'
import {
  type BillingEntity,
  getBillingPeriodUsageCost,
  type UsageQueryPeriod,
} from '@/lib/billing/core/usage-log'
import { isSubscriptionCycleCloseCurrent } from '@/lib/billing/cycle-close'
import { billingPolicy } from '@/lib/billing/subscriptions/policy'
import {
  hasUsableSubscriptionAccess,
  isOrgScopedSubscription,
} from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { OUTBOX_EVENT_TYPES } from '@/lib/billing/webhooks/outbox-events'
import { env, envNumber } from '@/lib/core/config/env'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { captureServerEvent } from '@/lib/posthog/server'

const logger = createLogger('ThresholdBilling')

const OVERAGE_THRESHOLD = envNumber(env.OVERAGE_THRESHOLD_DOLLARS, DEFAULT_OVERAGE_THRESHOLD)
const USAGE_TOTAL_EPSILON = 0.000001

/**
 * The subscription fields an organization's overage is priced from: everything
 * `computeOrgOverageAmount` reads besides the pooled ledger. Membership reaches
 * the amount only through these (a Team join or leave reconciles `seats`).
 */
interface OrganizationOverageTerms {
  plan: string
  seats: number | null
  metadata: unknown
  billingInterval: string | null
  periodStart: Date | null
  periodEnd: Date | null
  allowancePeriodStart: Date | null
  allowanceSeatMonths: string | null
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null)
}

function sameOverageTerms(a: OrganizationOverageTerms, b: OrganizationOverageTerms): boolean {
  return (
    a.plan === b.plan &&
    (a.seats ?? null) === (b.seats ?? null) &&
    JSON.stringify(a.metadata ?? null) === JSON.stringify(b.metadata ?? null) &&
    (a.billingInterval ?? null) === (b.billingInterval ?? null) &&
    sameInstant(a.periodStart, b.periodStart) &&
    sameInstant(a.periodEnd, b.periodEnd) &&
    sameInstant(a.allowancePeriodStart, b.allowancePeriodStart) &&
    (a.allowanceSeatMonths ?? null) === (b.allowanceSeatMonths ?? null)
  )
}

export type ThresholdSettlementErrorCode =
  | 'billing_period_elapsed'
  | 'billing_period_mismatch'
  | 'concurrent_state_change'
  | 'provider_failure'
  | 'required_state_missing'

type ThresholdSettlementNoOpReason =
  | 'already-settled'
  | 'below-threshold'
  | 'billing-blocked'
  | 'billing-ineligible'
  | 'no-subscription'
  | 'pending-cycle-close'
  | 'plan-ineligible'

export type ThresholdSettlementOutcome =
  | {
      status: 'no-op'
      reason: ThresholdSettlementNoOpReason
    }
  | {
      status: 'settled'
      settledVia: 'credits' | 'stripe'
    }

export class ThresholdSettlementError extends Error {
  get retryable(): boolean {
    return this.code !== 'billing_period_elapsed'
  }

  constructor(
    readonly code: ThresholdSettlementErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ThresholdSettlementError'
  }
}

export interface ThresholdBillingOptions {
  onError?: 'log' | 'throw'
  expectedBillingPeriod?: UsageQueryPeriod
}

type InternalThresholdSettlementResult =
  | {
      status: 'no-op'
      reason: ThresholdSettlementNoOpReason | 'concurrent-state-change' | 'required-state-missing'
    }
  | {
      status: 'settled'
      amount: number
      creditsApplied: number
      settledVia: 'credits' | 'stripe'
    }

function publicSettlementOutcome(
  options: ThresholdBillingOptions,
  result: InternalThresholdSettlementResult
): ThresholdSettlementOutcome | undefined {
  if (result.status === 'no-op') {
    if (result.reason === 'concurrent-state-change' || result.reason === 'required-state-missing') {
      return undefined
    }
    return options.expectedBillingPeriod ? { status: 'no-op', reason: result.reason } : undefined
  }
  return options.expectedBillingPeriod
    ? { status: 'settled', settledVia: result.settledVia }
    : undefined
}

function noOp(
  options: ThresholdBillingOptions,
  reason: ThresholdSettlementNoOpReason
): ThresholdSettlementOutcome | undefined {
  return options.expectedBillingPeriod ? { status: 'no-op', reason } : undefined
}

function requireSettlementState(
  options: ThresholdBillingOptions,
  message: string
): InternalThresholdSettlementResult {
  if (options.onError === 'throw') {
    throw new ThresholdSettlementError('required_state_missing', message)
  }
  return { status: 'no-op', reason: 'required-state-missing' }
}

function requireSettlementStateOutcome(
  options: ThresholdBillingOptions,
  message: string
): ThresholdSettlementOutcome | undefined {
  return publicSettlementOutcome(options, requireSettlementState(options, message))
}

function retryConcurrentSettlement(
  options: ThresholdBillingOptions,
  message: string
): InternalThresholdSettlementResult {
  if (options.onError === 'throw') {
    throw new ThresholdSettlementError('concurrent_state_change', message)
  }
  return { status: 'no-op', reason: 'concurrent-state-change' }
}

function assertExpectedBillingPeriod(
  billingEntity: BillingEntity,
  periodStart: Date | null | undefined,
  periodEnd: Date | null | undefined,
  options: ThresholdBillingOptions
): void {
  const expected = options.expectedBillingPeriod
  // A run admitted under a reporting period settles only once its contract has moved onto Stripe's
  // period, which the reporting one never matches.
  if (!expected || expected.source === 'reporting') return

  if (!periodStart || !periodEnd) {
    logger.error('Resolved subscription is missing its billing period', {
      billingEntity,
      expectedPeriodStart: expected.start.toISOString(),
      expectedPeriodEnd: expected.end.toISOString(),
    })
    if (options.onError === 'throw') {
      throw new ThresholdSettlementError(
        'required_state_missing',
        'Resolved subscription is missing its billing period'
      )
    }
    return
  }

  if (
    periodStart.getTime() !== expected.start.getTime() ||
    periodEnd.getTime() !== expected.end.getTime()
  ) {
    logger.warn('Frozen billing period does not match the resolved subscription period', {
      billingEntity,
      expectedPeriodStart: expected.start.toISOString(),
      expectedPeriodEnd: expected.end.toISOString(),
      resolvedPeriodStart: periodStart.toISOString(),
      resolvedPeriodEnd: periodEnd.toISOString(),
    })
    throw new ThresholdSettlementError(
      expected.end.getTime() <= periodStart.getTime()
        ? 'billing_period_elapsed'
        : 'billing_period_mismatch',
      'Frozen billing period is no longer the active subscription period'
    )
  }
}

function normalizeSettlementError(error: unknown, options: ThresholdBillingOptions): unknown {
  if (options.onError !== 'throw' || error instanceof ThresholdSettlementError) {
    return error
  }
  return new ThresholdSettlementError('provider_failure', 'Billing settlement provider failed', {
    cause: toError(error),
  })
}

function shouldThrowSettlementError(error: unknown, options: ThresholdBillingOptions): boolean {
  return (
    options.onError === 'throw' ||
    (error instanceof ThresholdSettlementError &&
      (error.code === 'billing_period_mismatch' || error.code === 'billing_period_elapsed'))
  )
}

/**
 * Runs threshold billing against an already-resolved payer entity.
 */
export async function checkAndBillPayerOverageThreshold(
  billingEntity: BillingEntity,
  options: ThresholdBillingOptions = {}
): Promise<ThresholdSettlementOutcome | undefined> {
  if (billingEntity.type === 'organization') {
    return checkAndBillOrganizationOverageThreshold(billingEntity.id, options)
  }

  let personalSubscription: HighestPrioritySubscription
  try {
    personalSubscription = await getHighestPriorityPersonalSubscription(billingEntity.id, {
      onError: 'throw',
    })
  } catch (error) {
    const settlementError = normalizeSettlementError(error, options)
    logger.error('Unable to resolve personal subscription for threshold settlement', {
      billingEntity,
      error: toError(settlementError).message,
      settlementErrorCode:
        settlementError instanceof ThresholdSettlementError ? settlementError.code : undefined,
    })
    if (shouldThrowSettlementError(settlementError, options)) {
      throw settlementError
    }
    return undefined
  }
  return checkAndBillOverageThreshold(billingEntity.id, personalSubscription, options)
}

export async function checkAndBillOverageThreshold(
  userId: string,
  preloadedSubscription?: HighestPrioritySubscription,
  options: ThresholdBillingOptions = {}
): Promise<ThresholdSettlementOutcome | undefined> {
  try {
    const threshold = OVERAGE_THRESHOLD

    const userSubscription =
      preloadedSubscription === undefined
        ? await getHighestPrioritySubscription(userId)
        : preloadedSubscription
    const billingStatus = await getEffectiveBillingStatus(userId)

    if (!userSubscription) {
      logger.debug('No active subscription for threshold billing', { userId })
      return noOp(options, 'no-subscription')
    }

    if (billingPolicy(userSubscription, userSubscription.sponsorship).overage !== 'invoice') {
      return noOp(options, 'plan-ineligible')
    }

    assertExpectedBillingPeriod(
      { type: 'user', id: userId },
      userSubscription.periodStart,
      userSubscription.periodEnd,
      options
    )

    if (!hasUsableSubscriptionAccess(userSubscription.status, billingStatus.billingBlocked)) {
      logger.debug('Subscription is not eligible for threshold billing', { userId })
      return noOp(options, 'billing-ineligible')
    }

    // Org-scoped subs are billed at the org level regardless of plan name.
    if (isOrgScopedSubscription(userSubscription, userId)) {
      logger.debug('Org-scoped subscription detected - triggering org-level threshold billing', {
        userId,
        organizationId: userSubscription.referenceId,
        plan: userSubscription.plan,
      })
      return checkAndBillOrganizationOverageThreshold(userSubscription.referenceId, options)
    }

    // Defer settlement while the previous period's cycle close is pending so
    // `billedOverageThisPeriod` never mixes periods (see
    // `isSubscriptionCycleCloseCurrent`). The sweep closes it within hours and
    // a later threshold attempt settles normally.
    if (!(await isSubscriptionCycleCloseCurrent(userSubscription.id))) {
      logger.debug('Previous period cycle close pending; deferring threshold billing', { userId })
      return noOp(options, 'pending-cycle-close')
    }

    const currentOverage = await calculateSubscriptionOverage({
      id: userSubscription.id,
      plan: userSubscription.plan,
      referenceId: userSubscription.referenceId,
      seats: userSubscription.seats,
      metadata: userSubscription.metadata,
      billingInterval: userSubscription.billingInterval,
      periodStart: userSubscription.periodStart,
      periodEnd: userSubscription.periodEnd,
      sponsorship: userSubscription.sponsorship,
    })

    if (currentOverage < threshold) {
      logger.debug('Threshold billing check below threshold before locking user stats', {
        userId,
        plan: userSubscription.plan,
        currentOverage,
        threshold,
      })
      return noOp(options, 'below-threshold')
    }

    const stripeSubscriptionId = userSubscription.stripeSubscriptionId
    if (!stripeSubscriptionId) {
      logger.error('No Stripe subscription ID found', { userId })
      return requireSettlementStateOutcome(
        options,
        'Stripe subscription state is required for settlement'
      )
    }

    const customerRows = await db
      .select({ stripeCustomerId: subscription.stripeCustomerId })
      .from(subscription)
      .where(eq(subscription.id, userSubscription.id))
      .limit(1)
    const customerId = customerRows[0]?.stripeCustomerId
    if (!customerId) {
      logger.error('No Stripe customer ID found', { userId, subscriptionId: userSubscription.id })
      return requireSettlementStateOutcome(
        options,
        'Stripe customer state is required for settlement'
      )
    }

    const periodEnd = userSubscription.periodEnd
      ? Math.floor(userSubscription.periodEnd.getTime() / 1000)
      : Math.floor(Date.now() / 1000)
    const billingPeriod = new Date(periodEnd * 1000).toISOString().slice(0, 7)
    const totalOverageCents = Math.round(currentOverage * 100)

    const billedResult = await dbFor('billing').transaction(
      async (tx): Promise<InternalThresholdSettlementResult> => {
        await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${BILLING_LOCK_TIMEOUT_MS}ms'`))

        const statsRecords = await tx
          .select()
          .from(userStats)
          .where(eq(userStats.userId, userId))
          .for('update')
          .limit(1)

        if (statsRecords.length === 0) {
          logger.warn('User stats not found for threshold billing', { userId })
          return requireSettlementState(options, 'User stats are required for settlement')
        }

        // Revalidate the preflight gate under the tracker lock: a rollover and
        // its cycle close (which resets `billedOverageThisPeriod`) can commit
        // between the unlocked check and this transaction, and a settlement
        // computed from the elapsed period must not land on the new period's
        // tracker.
        if (
          !(await isSubscriptionCycleCloseCurrent(userSubscription.id, {
            executor: tx,
            expectedPeriodStart: userSubscription.periodStart,
          }))
        ) {
          logger.debug('Subscription period advanced during threshold settlement; retry later', {
            userId,
          })
          return retryConcurrentSettlement(
            options,
            'Subscription period advanced during threshold settlement'
          )
        }

        const stats = statsRecords[0]
        const billedOverageThisPeriod = toNumber(toDecimal(stats.billedOverageThisPeriod))
        const unbilledOverage = Math.max(0, currentOverage - billedOverageThisPeriod)

        logger.debug('Threshold billing check', {
          userId,
          plan: userSubscription.plan,
          currentOverage,
          billedOverageThisPeriod,
          unbilledOverage,
          threshold,
        })

        if (unbilledOverage < threshold) {
          return {
            status: 'no-op',
            reason: unbilledOverage <= USAGE_TOTAL_EPSILON ? 'already-settled' : 'below-threshold',
          }
        }

        // Apply credits to reduce the amount to bill (use stats from locked row)
        let amountToBill = unbilledOverage
        let creditsApplied = 0
        const creditBalance = toNumber(toDecimal(stats.creditBalance))

        if (creditBalance > 0) {
          creditsApplied = Math.min(creditBalance, amountToBill)
          await tx
            .update(userStats)
            .set({
              creditBalance: sql`GREATEST(0, ${userStats.creditBalance} - ${creditsApplied})`,
            })
            .where(eq(userStats.userId, userId))
          amountToBill = amountToBill - creditsApplied

          logger.info('Applied credits to reduce threshold overage', {
            userId,
            creditBalance,
            creditsApplied,
            remainingToBill: amountToBill,
          })
        }

        // If credits covered everything, bump billed tracker but don't enqueue Stripe invoice.
        if (amountToBill <= 0) {
          await tx
            .update(userStats)
            .set({
              billedOverageThisPeriod: sql`${userStats.billedOverageThisPeriod} + ${unbilledOverage}`,
            })
            .where(eq(userStats.userId, userId))

          logger.info('Credits fully covered threshold overage', {
            userId,
            creditsApplied,
            unbilledOverage,
          })
          return {
            status: 'settled',
            amount: unbilledOverage,
            creditsApplied,
            settledVia: 'credits',
          }
        }

        const amountCents = Math.round(amountToBill * 100)

        await tx
          .update(userStats)
          .set({
            billedOverageThisPeriod: sql`${userStats.billedOverageThisPeriod} + ${unbilledOverage}`,
          })
          .where(eq(userStats.userId, userId))

        await enqueueOutboxEvent(tx, OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE, {
          customerId,
          stripeSubscriptionId,
          amountCents,
          description: `Threshold overage billing – ${billingPeriod}`,
          itemDescription: `Usage overage ($${amountToBill.toFixed(2)})`,
          billingPeriod,
          invoiceIdemKeyStem: `threshold-overage-invoice:${customerId}:${stripeSubscriptionId}:${billingPeriod}:${totalOverageCents}:${amountCents}`,
          itemIdemKeyStem: `threshold-overage-item:${customerId}:${stripeSubscriptionId}:${billingPeriod}:${totalOverageCents}:${amountCents}`,
          metadata: {
            type: 'overage_threshold_billing',
            userId,
            subscriptionId: stripeSubscriptionId,
            billingPeriod,
            totalOverageAtTimeOfBilling: currentOverage.toFixed(2),
          },
        })

        logger.info('Queued threshold overage invoice for Stripe', {
          userId,
          plan: userSubscription.plan,
          amountToBill,
          billingPeriod,
          creditsApplied,
          totalProcessed: unbilledOverage,
          newBilledTotal: billedOverageThisPeriod + unbilledOverage,
        })

        return { status: 'settled', amount: amountToBill, creditsApplied, settledVia: 'stripe' }
      }
    )

    if (billedResult.status === 'settled') {
      const { amount, creditsApplied, settledVia } = billedResult
      const settledLabel = settledVia === 'credits' ? 'covered by credits' : 'billed'
      recordAudit({
        actorId: userId,
        action: AuditAction.OVERAGE_BILLED,
        resourceType: AuditResourceType.BILLING,
        resourceId: userSubscription.id,
        description: `Overage of $${amount.toFixed(2)} ${settledLabel} for user ${userId}`,
        metadata: {
          entityType: 'user',
          referenceId: userId,
          plan: userSubscription.plan,
          amount,
          currency: 'usd',
          creditsApplied,
          settledVia,
          billingPeriod,
        },
      })
      captureServerEvent(userId, 'overage_billed', {
        amount,
        currency: 'usd',
        entity_type: 'user',
        reference_id: userId,
        settled_via: settledVia,
      })
    }
    return publicSettlementOutcome(options, billedResult)
  } catch (error) {
    const settlementError = normalizeSettlementError(error, options)
    logger.error('Error in threshold billing check', {
      userId,
      error: toError(settlementError).message,
      settlementErrorCode:
        settlementError instanceof ThresholdSettlementError ? settlementError.code : undefined,
    })
    if (shouldThrowSettlementError(settlementError, options)) {
      throw settlementError
    }
  }
}

async function checkAndBillOrganizationOverageThreshold(
  organizationId: string,
  options: ThresholdBillingOptions
): Promise<ThresholdSettlementOutcome | undefined> {
  try {
    const threshold = OVERAGE_THRESHOLD

    logger.debug('Starting organization threshold billing check', { organizationId, threshold })

    const orgSubscription = await getOrganizationSubscriptionUsable(organizationId, {
      onError: options.onError === 'throw' ? 'throw' : 'return-null',
    })

    if (!orgSubscription) {
      logger.debug('No active subscription for organization', { organizationId })
      return noOp(options, 'no-subscription')
    }

    if (billingPolicy(orgSubscription, orgSubscription.sponsorship).overage !== 'invoice') {
      logger.debug('Organization plan not eligible for overage billing, skipping', {
        organizationId,
        plan: orgSubscription.plan,
      })
      return noOp(options, 'plan-ineligible')
    }

    assertExpectedBillingPeriod(
      { type: 'organization', id: organizationId },
      orgSubscription.periodStart,
      orgSubscription.periodEnd,
      options
    )

    if (await isOrganizationBillingBlocked(organizationId)) {
      logger.debug('Organization billing blocked for threshold billing', { organizationId })
      return noOp(options, 'billing-blocked')
    }

    // Defer settlement while the previous period's cycle close is pending so
    // `billedOverageThisPeriod` never mixes periods (see
    // `isSubscriptionCycleCloseCurrent`). The sweep closes it within hours and
    // a later threshold attempt settles normally.
    if (!(await isSubscriptionCycleCloseCurrent(orgSubscription.id))) {
      logger.debug('Previous period cycle close pending; deferring org threshold billing', {
        organizationId,
      })
      return noOp(options, 'pending-cycle-close')
    }

    logger.debug('Found organization subscription', {
      organizationId,
      plan: orgSubscription.plan,
      seats: orgSubscription.seats,
      stripeSubscriptionId: orgSubscription.stripeSubscriptionId,
    })

    // Only the owner's row: it holds the organization's billed-overage tracker.
    const [owner] = await db
      .select({
        userId: member.userId,
        billedOverageThisPeriod: userStats.billedOverageThisPeriod,
      })
      .from(member)
      .leftJoin(userStats, eq(userStats.userId, member.userId))
      .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
      .limit(1)

    if (!owner) {
      logger.error(
        'Organization has no owner when running threshold billing — data integrity issue, skipping',
        { organizationId }
      )
      return requireSettlementStateOutcome(options, 'Organization owner is required for settlement')
    }

    const ledgerUsage =
      orgSubscription.periodStart && orgSubscription.periodEnd
        ? await getBillingPeriodUsageCost(
            { type: 'organization', id: organizationId },
            { start: orgSubscription.periodStart, end: orgSubscription.periodEnd }
          )
        : 0

    const {
      totalOverage: currentOverage,
      baseSubscriptionAmount: basePrice,
      effectiveUsage: effectiveTeamUsage,
    } = await computeOrgOverageAmount({
      subscription: {
        plan: orgSubscription.plan,
        seats: orgSubscription.seats ?? null,
        metadata: orgSubscription.metadata,
        billingInterval: orgSubscription.billingInterval,
        periodStart: orgSubscription.periodStart,
        allowancePeriodStart: orgSubscription.allowancePeriodStart,
        allowanceSeatMonths: orgSubscription.allowanceSeatMonths,
      },
      periodStart: orgSubscription.periodStart ?? null,
      periodEnd: orgSubscription.periodEnd ?? null,
      organizationId,
      pooledLedgerUsage: ledgerUsage,
    })

    // Only a charge that can produce a new invoice takes the settlement locks: past the first
    // crossing, every other charge would otherwise queue on the owner's rows to find nothing to
    // bill. A stale (lower) tracker only sends a call on to the locked recheck below.
    const preLockUnbilledOverage = Math.max(
      0,
      currentOverage - toNumber(toDecimal(owner.billedOverageThisPeriod ?? 0))
    )
    if (preLockUnbilledOverage < threshold) {
      logger.debug('Organization unbilled overage below threshold before locking', {
        organizationId,
        ledgerUsage,
        effectiveTeamUsage,
        basePrice,
        currentOverage,
        unbilledOverage: preLockUnbilledOverage,
        threshold,
      })
      return noOp(
        options,
        preLockUnbilledOverage <= USAGE_TOTAL_EPSILON ? 'already-settled' : 'below-threshold'
      )
    }

    // Validate Stripe identifiers BEFORE mutating credits/trackers.
    const stripeSubscriptionId = orgSubscription.stripeSubscriptionId
    if (!stripeSubscriptionId) {
      logger.error('No Stripe subscription ID for organization', { organizationId })
      return requireSettlementStateOutcome(
        options,
        'Stripe subscription state is required for organization settlement'
      )
    }

    const customerId = orgSubscription.stripeCustomerId
    if (!customerId) {
      logger.error('No Stripe customer ID for organization', { organizationId })
      return requireSettlementStateOutcome(
        options,
        'Stripe customer state is required for organization settlement'
      )
    }

    const periodEnd = orgSubscription.periodEnd
      ? Math.floor(orgSubscription.periodEnd.getTime() / 1000)
      : Math.floor(Date.now() / 1000)
    const billingPeriod = new Date(periodEnd * 1000).toISOString().slice(0, 7)
    const totalOverageCents = Math.round(currentOverage * 100)

    const orgBilledResult = await dbFor('billing').transaction(
      async (
        tx
      ): Promise<
        InternalThresholdSettlementResult & {
          ownerId?: string
        }
      > => {
        await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${BILLING_LOCK_TIMEOUT_MS}ms'`))

        const lockedOwnerRows = await tx
          .select({ userId: member.userId })
          .from(member)
          .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
          .for('update')
          .limit(1)
        const lockedOwnerId = lockedOwnerRows[0]?.userId
        if (!lockedOwnerId) {
          logger.error('Organization owner not found after locking organization', {
            organizationId,
          })
          return requireSettlementState(options, 'Organization owner is required for settlement')
        }

        const ownerStatsLock = await tx
          .select()
          .from(userStats)
          .where(eq(userStats.userId, lockedOwnerId))
          .for('update')
          .limit(1)
        if (ownerStatsLock.length === 0) {
          logger.error('Owner stats not found', { organizationId, ownerId: lockedOwnerId })
          return requireSettlementState(options, 'Owner stats are required for settlement')
        }

        // Same under-lock revalidation as the personal path (see above).
        if (
          !(await isSubscriptionCycleCloseCurrent(orgSubscription.id, {
            executor: tx,
            expectedPeriodStart: orgSubscription.periodStart,
          }))
        ) {
          logger.debug('Organization period advanced during threshold settlement; retry later', {
            organizationId,
          })
          return retryConcurrentSettlement(
            options,
            'Organization period advanced during threshold settlement'
          )
        }

        const orgLock = await tx
          .select()
          .from(organization)
          .where(eq(organization.id, organizationId))
          .for('update')
          .limit(1)

        if (orgLock.length === 0) {
          logger.error('Organization not found', { organizationId })
          return requireSettlementState(options, 'Organization state is required for settlement')
        }

        // The amount was priced before the locks from the owner's tracker and these terms. A
        // membership change that moves either (an ownership transfer, a Team seat reconcile) since
        // then refuses the settlement; one that moves neither cannot change what is billed.
        const [lockedTerms] = await tx
          .select({
            plan: subscription.plan,
            seats: subscription.seats,
            metadata: subscription.metadata,
            billingInterval: subscription.billingInterval,
            periodStart: subscription.periodStart,
            periodEnd: subscription.periodEnd,
            allowancePeriodStart: subscription.allowancePeriodStart,
            allowanceSeatMonths: subscription.allowanceSeatMonths,
          })
          .from(subscription)
          .where(eq(subscription.id, orgSubscription.id))
          .limit(1)
        if (
          !lockedTerms ||
          lockedOwnerId !== owner.userId ||
          !sameOverageTerms(orgSubscription, lockedTerms)
        ) {
          logger.info('Organization owner or overage terms changed during threshold billing', {
            organizationId,
            ownerChanged: lockedOwnerId !== owner.userId,
          })
          return retryConcurrentSettlement(
            options,
            'Organization owner or overage terms changed during threshold settlement'
          )
        }

        const totalBilledOverage = toNumber(toDecimal(ownerStatsLock[0].billedOverageThisPeriod))
        const orgCreditBalance = toNumber(toDecimal(orgLock[0].creditBalance))

        const unbilledOverage = Math.max(0, currentOverage - totalBilledOverage)

        logger.debug('Organization threshold billing check', {
          organizationId,
          ledgerUsage,
          effectiveTeamUsage,
          basePrice,
          currentOverage,
          totalBilledOverage,
          unbilledOverage,
          threshold,
        })

        if (unbilledOverage < threshold) {
          return {
            status: 'no-op',
            reason: unbilledOverage <= USAGE_TOTAL_EPSILON ? 'already-settled' : 'below-threshold',
          }
        }

        let amountToBill = unbilledOverage
        let creditsApplied = 0

        if (orgCreditBalance > 0) {
          creditsApplied = Math.min(orgCreditBalance, amountToBill)
          await tx
            .update(organization)
            .set({
              creditBalance: sql`GREATEST(0, ${organization.creditBalance} - ${creditsApplied})`,
            })
            .where(eq(organization.id, organizationId))
          amountToBill = amountToBill - creditsApplied

          logger.info('Applied org credits to reduce threshold overage', {
            organizationId,
            creditBalance: orgCreditBalance,
            creditsApplied,
            remainingToBill: amountToBill,
          })
        }

        // If credits covered everything, bump billed tracker but don't enqueue Stripe invoice.
        if (amountToBill <= 0) {
          await tx
            .update(userStats)
            .set({
              billedOverageThisPeriod: sql`${userStats.billedOverageThisPeriod} + ${unbilledOverage}`,
            })
            .where(eq(userStats.userId, lockedOwnerId))

          logger.info('Credits fully covered org threshold overage', {
            organizationId,
            creditsApplied,
            unbilledOverage,
          })
          return {
            status: 'settled',
            amount: unbilledOverage,
            creditsApplied,
            ownerId: lockedOwnerId,
            settledVia: 'credits',
          }
        }

        const amountCents = Math.round(amountToBill * 100)

        // Bump billed tracker and enqueue Stripe invoice atomically.
        // See user-path above for the full retry-invariant reasoning.
        await tx
          .update(userStats)
          .set({
            billedOverageThisPeriod: sql`${userStats.billedOverageThisPeriod} + ${unbilledOverage}`,
          })
          .where(eq(userStats.userId, lockedOwnerId))

        await enqueueOutboxEvent(tx, OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE, {
          customerId,
          stripeSubscriptionId,
          amountCents,
          description: `Organization threshold overage billing – ${billingPeriod}`,
          itemDescription: `Organization usage overage ($${amountToBill.toFixed(2)})`,
          billingPeriod,
          invoiceIdemKeyStem: `threshold-overage-org-invoice:${customerId}:${stripeSubscriptionId}:${billingPeriod}:${totalOverageCents}:${amountCents}`,
          itemIdemKeyStem: `threshold-overage-org-item:${customerId}:${stripeSubscriptionId}:${billingPeriod}:${totalOverageCents}:${amountCents}`,
          metadata: {
            type: 'overage_threshold_billing_org',
            organizationId,
            subscriptionId: stripeSubscriptionId,
            billingPeriod,
            totalOverageAtTimeOfBilling: currentOverage.toFixed(2),
          },
        })

        logger.info('Queued organization threshold overage invoice for Stripe', {
          organizationId,
          ownerId: lockedOwnerId,
          creditsApplied,
          amountBilled: amountToBill,
          totalProcessed: unbilledOverage,
          billingPeriod,
        })

        return {
          status: 'settled',
          amount: amountToBill,
          creditsApplied,
          ownerId: lockedOwnerId,
          settledVia: 'stripe',
        }
      }
    )

    if (orgBilledResult.status === 'settled') {
      const { amount, creditsApplied, ownerId, settledVia } = orgBilledResult
      if (!ownerId) {
        throw new ThresholdSettlementError(
          'required_state_missing',
          'Organization settlement result is missing its owner'
        )
      }
      const settledLabel = settledVia === 'credits' ? 'covered by credits' : 'billed'
      recordAudit({
        actorId: ownerId,
        action: AuditAction.OVERAGE_BILLED,
        resourceType: AuditResourceType.BILLING,
        resourceId: orgSubscription.id,
        description: `Overage of $${amount.toFixed(2)} ${settledLabel} for organization ${organizationId}`,
        metadata: {
          entityType: 'organization',
          referenceId: organizationId,
          organizationId,
          plan: orgSubscription.plan,
          amount,
          currency: 'usd',
          creditsApplied,
          settledVia,
          billingPeriod,
        },
      })
      captureServerEvent(ownerId, 'overage_billed', {
        amount,
        currency: 'usd',
        entity_type: 'organization',
        reference_id: organizationId,
        settled_via: settledVia,
      })
    }
    return publicSettlementOutcome(options, orgBilledResult)
  } catch (error) {
    const settlementError = normalizeSettlementError(error, options)
    logger.error('Error in organization threshold billing', {
      organizationId,
      error: toError(settlementError).message,
      settlementErrorCode:
        settlementError instanceof ThresholdSettlementError ? settlementError.code : undefined,
    })
    if (shouldThrowSettlementError(settlementError, options)) {
      throw settlementError
    }
  }
}
