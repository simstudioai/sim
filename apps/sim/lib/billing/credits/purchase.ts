import { db } from '@sim/db'
import { organization, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { PRO_TRIAL_USAGE_LIMIT_DOLLARS } from '@/lib/billing/constants'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { raiseSponsoredTeamLimitForCredit } from '@/lib/billing/organization'
import {
  getOrgIncludedUsageDollars,
  getPlanPricing,
  isCreditFundedSponsorship,
  isSponsoredSubscription,
  isTrialingSubscription,
  type OrgAllowanceInput,
} from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'

const logger = createLogger('CreditPurchase')

/**
 * Sets usage limit to planBase + creditBalance.
 * This ensures users can use their plan's included amount plus any prepaid credits. A personal
 * trial's base is its fixed allowance, not the plan's; a sponsored Enterprise pilot's credit waits
 * for a paid contract, so its limit stays at the plan base. A sponsored Team's limit follows its
 * close cycle instead: `addedCredit` is the credit just added, usable at once even while credit
 * owed for an unclosed period is held back.
 */
export async function setUsageLimitForCredits(
  entityType: 'user' | 'organization',
  entityId: string,
  subscription: OrgAllowanceInput & { plan: string; status: string | null },
  seats: number | null,
  creditBalance: number,
  addedCredit: number
): Promise<void> {
  try {
    if (entityType === 'organization' && isCreditFundedSponsorship(subscription)) {
      if (await raiseSponsoredTeamLimitForCredit(entityId, addedCredit)) return
      // The sponsorship stopped governing after the caller read it: raise the limit for the
      // subscription that governs now, never the ended sponsorship's cap.
      const governing = await getOrganizationSubscription(entityId, { onError: 'throw' })
      if (!governing || isCreditFundedSponsorship(governing)) return
      return setUsageLimitForCredits(
        entityType,
        entityId,
        governing,
        governing.seats,
        creditBalance,
        addedCredit
      )
    }
    const planBase =
      entityType === 'organization'
        ? getOrgIncludedUsageDollars({ ...subscription, seats })
        : isTrialingSubscription(subscription)
          ? PRO_TRIAL_USAGE_LIMIT_DOLLARS
          : getPlanPricing(subscription).basePrice
    const creditBalanceNum =
      isSponsoredSubscription(subscription) && !isCreditFundedSponsorship(subscription)
        ? 0
        : Number(creditBalance)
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
