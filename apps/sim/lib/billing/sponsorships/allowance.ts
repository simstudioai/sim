import { db } from '@sim/db'
import { teamSponsorship } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { CREDITS_PER_DOLLAR } from '@/lib/billing/constants'
import { getPlanTierCredits, getPlanWeeklyRefreshDollars } from '@/lib/billing/plan-helpers'
import { Decimal, toDecimal } from '@/lib/billing/utils/decimal'
import type { DbOrTx } from '@/lib/db/types'

/** Calendar months retain the original day/time even after a short month. Access expiry is separate. */
export function sponsorshipUsagePeriod(anchor: Date, at: Date) {
  if (!Number.isFinite(anchor.getTime()) || !Number.isFinite(at.getTime()) || at < anchor)
    throw new Error('Sponsorship usage requires a valid time at or after its anchor')
  const boundary = (offset: number) => {
    const date = new Date(anchor)
    date.setUTCDate(1)
    date.setUTCMonth(anchor.getUTCMonth() + offset)
    const lastDay = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)
    ).getUTCDate()
    date.setUTCDate(Math.min(anchor.getUTCDate(), lastDay))
    return date
  }
  let offset =
    (at.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + at.getUTCMonth() - anchor.getUTCMonth()
  if (boundary(offset) > at) offset--
  return { start: boundary(offset), end: boundary(offset + 1), source: 'sponsorship' as const }
}

/**
 * Original sponsored accounting authority, including late settlement after expiry/revocation.
 * This is not an access grant: admission independently checks the current effective context.
 */
export async function getSponsoredAllowanceContext(
  organizationId: string,
  at = new Date(),
  executor: DbOrTx = db
) {
  const [award] = await executor
    .select()
    .from(teamSponsorship)
    .where(eq(teamSponsorship.organizationId, organizationId))
    .limit(1)
  if (!award?.startsAt || at < award.startsAt) return null
  return {
    organizationId,
    sponsorshipId: award.id,
    accountingIdentity: `sponsorship:${award.id}`,
    tier: award.tier,
    seats: award.seatCap,
    anchor: award.startsAt,
    period: sponsorshipUsagePeriod(award.startsAt, at),
    includedUsageDollars: (getPlanTierCredits(award.tier) / CREDITS_PER_DOLLAR) * award.seatCap,
    weeklyRefreshDollars: getPlanWeeklyRefreshDollars(award.tier),
  }
}

/** Admission after period settlement; forgiven overshoot never becomes debt against a later grant. */
export function sponsoredUsageHeadroom(input: {
  usageAfterRefresh: number
  includedUsageDollars: number
  creditsApplied: string
  absorbedOverage: string
  creditBalance: string
  configuredUsageLimit: string
}) {
  const currentUsage = Decimal.max(
    0,
    toDecimal(input.usageAfterRefresh).minus(input.absorbedOverage)
  )
  const creditBackedLimit = toDecimal(input.includedUsageDollars)
    .plus(input.creditsApplied)
    .plus(input.creditBalance)
  const configured = Decimal.max(input.includedUsageDollars, toDecimal(input.configuredUsageLimit))
  const limit = Decimal.min(configured, creditBackedLimit)
  return {
    currentUsage: currentUsage.toNumber(),
    limit: limit.toNumber(),
    isExceeded: currentUsage.gte(limit),
  }
}
