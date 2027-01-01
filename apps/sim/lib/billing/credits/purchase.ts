import { db } from '@sim/db'
import { creditPurchaseGrant, organization, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { PRO_TRIAL_USAGE_LIMIT_DOLLARS } from '@/lib/billing/constants'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { addCredits } from '@/lib/billing/credits/balance'
import {
  addSponsoredTeamCreditTx,
  syncSponsoredTeamLimit,
  withSponsoredTeamMeasurement,
} from '@/lib/billing/sponsorships/team-limit'
import { billingPolicy, type BillingPolicySponsorship } from '@/lib/billing/subscriptions/policy'
import {
  getOrgIncludedUsageDollars,
  getPlanPricing,
  isTrialingSubscription,
  type OrgAllowanceInput,
} from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('CreditPurchase')

/**
 * What {@link addPrepaidCredit} did: added the credit to the balance, added it to a sponsored
 * Team (which also settled its pending period and set its limit), or added nothing because the
 * Stripe invoice's credit was already added.
 */
export type PrepaidCreditOutcome = 'added' | 'added-sponsored' | 'already-added'

/**
 * Adds prepaid credit to a user or organization: the one entry for purchases and admin grants.
 * An organization a sponsored Team governs takes it through {@link addSponsoredTeamCreditTx};
 * any other entity's balance takes it directly, and a missing balance row throws.
 *
 * With `stripeInvoiceId`, the grant is recorded in `credit_purchase_grant` in the same
 * transaction, so a replayed or concurrent delivery of the invoice adds nothing and reports
 * `already-added`, whatever became of the webhook idempotency record.
 */
export async function addPrepaidCredit(
  entityType: 'user' | 'organization',
  entityId: string,
  amount: number,
  { stripeInvoiceId }: { stripeInvoiceId?: string } = {}
): Promise<PrepaidCreditOutcome> {
  const recordGrant = async (tx: DbTransaction): Promise<boolean> => {
    if (!stripeInvoiceId) return true
    const recorded = await tx
      .insert(creditPurchaseGrant)
      .values({ stripeInvoiceId, entityType, entityId, amount: amount.toString() })
      .onConflictDoNothing({ target: creditPurchaseGrant.stripeInvoiceId })
      .returning({ stripeInvoiceId: creditPurchaseGrant.stripeInvoiceId })
    return recorded.length > 0
  }

  if (entityType === 'user') {
    return db.transaction(async (tx): Promise<PrepaidCreditOutcome> => {
      if (!(await recordGrant(tx))) return 'already-added'
      await addCredits(entityType, entityId, amount, tx)
      return 'added'
    })
  }

  return withSponsoredTeamMeasurement<PrepaidCreditOutcome>(
    entityId,
    async (tx, measured, isLastAttempt) => {
      if (!(await recordGrant(tx))) return 'already-added'
      const sponsored = await addSponsoredTeamCreditTx(tx, entityId, amount, measured, {
        holdIfUnmeasured: isLastAttempt,
      })
      if (sponsored === 'unmeasured') return 'unmeasured'
      if (sponsored === 'applied') return 'added-sponsored'
      await addCredits(entityType, entityId, amount, tx)
      return 'added'
    }
  )
}

/**
 * Sets usage limit to planBase + creditBalance.
 * This ensures users can use their plan's included amount plus any prepaid credits. A personal
 * trial's base is its fixed allowance, not the plan's; a sponsored Enterprise pilot's credit waits
 * for a paid contract, so its limit stays at the plan base. A sponsored Team's limit is set
 * exactly, after taking what an unclosed period owes from its credit.
 */
export async function setUsageLimitForCredits(
  entityType: 'user' | 'organization',
  entityId: string,
  subscription: OrgAllowanceInput & {
    plan: string
    status: string | null
    /** The subscription's sponsorship record, or null when it was never sponsored. */
    sponsorship: BillingPolicySponsorship | null
  },
  seats: number | null,
  creditBalance: number
): Promise<void> {
  try {
    const policy = billingPolicy(subscription, subscription.sponsorship)
    if (entityType === 'organization' && policy.sponsorship === 'team') {
      if (await syncSponsoredTeamLimit(entityId)) return
      // The sponsorship stopped governing after the caller read it: raise the limit for the
      // subscription that governs now, never the ended sponsorship's cap.
      const governing = await getOrganizationSubscription(entityId, { onError: 'throw' })
      if (!governing || billingPolicy(governing, governing.sponsorship).sponsorship === 'team') {
        return
      }
      return setUsageLimitForCredits(
        entityType,
        entityId,
        governing,
        governing.seats,
        creditBalance
      )
    }
    const planBase =
      entityType === 'organization'
        ? getOrgIncludedUsageDollars({ ...subscription, seats })
        : isTrialingSubscription(subscription)
          ? PRO_TRIAL_USAGE_LIMIT_DOLLARS
          : getPlanPricing(subscription).basePrice
    const creditBalanceNum = policy.creditCountsTowardLimit ? Number(creditBalance) : 0
    const newLimit = planBase + creditBalanceNum

    if (entityType === 'organization') {
      const orgRows = await db
        .select({ orgUsageLimit: organization.orgUsageLimit })
        .from(organization)
        .where(eq(organization.id, entityId))
        .limit(1)

      const currentLimit = orgRows.length > 0 ? toNumber(toDecimal(orgRows[0].orgUsageLimit)) : 0

      if (newLimit > currentLimit) {
        await db
          .update(organization)
          .set({ orgUsageLimit: newLimit.toString() })
          .where(eq(organization.id, entityId))

        logger.info('Set org usage limit to planBase + credits', {
          organizationId: entityId,
          plan: subscription.plan,
          seats,
          planBase,
          creditBalance,
          previousLimit: currentLimit,
          newLimit,
        })
      }
    } else {
      const userStatsRows = await db
        .select({ currentUsageLimit: userStats.currentUsageLimit })
        .from(userStats)
        .where(eq(userStats.userId, entityId))
        .limit(1)

      const currentLimit =
        userStatsRows.length > 0 ? toNumber(toDecimal(userStatsRows[0].currentUsageLimit)) : 0

      if (newLimit > currentLimit) {
        await db
          .update(userStats)
          .set({ currentUsageLimit: newLimit.toString() })
          .where(eq(userStats.userId, entityId))

        logger.info('Set user usage limit to planBase + credits', {
          userId: entityId,
          plan: subscription.plan,
          planBase,
          creditBalance,
          previousLimit: currentLimit,
          newLimit,
        })
      }
    }
  } catch (error) {
    logger.error('Failed to set usage limit for credits', { entityType, entityId, error })
  }
}
