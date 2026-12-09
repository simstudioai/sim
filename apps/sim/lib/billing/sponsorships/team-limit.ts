/**
 * A sponsored Team's usage limit: its allowance plus its prepaid credit, exactly, with each
 * elapsed period's overage settled from that credit at the rollover rather than at the close.
 */
import { db } from '@sim/db'
import { organization, subscriptionSponsorship } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq, type SQL, sql } from 'drizzle-orm'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { measureUnclosedOrgOverage } from '@/lib/billing/cycle-close'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import type { SubscriptionSponsorship } from '@/lib/billing/sponsorships/records'
import { billingPolicy, sponsoredSeatCount } from '@/lib/billing/subscriptions/policy'
import { getOrgIncludedUsageDollars } from '@/lib/billing/subscriptions/utils'
import { Decimal, toDecimal, toFixedString, toNumber } from '@/lib/billing/utils/decimal'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'

const logger = createLogger('SponsoredTeamLimit')

/** What a credit-funded sponsorship's elapsed, unclosed period owes, measured outside any lock. */
interface SponsoredTeamOwed {
  subscriptionId: string
  periodStart: Date
  owed: number
}

/**
 * Measures what the elapsed period of the credit-funded sponsorship governing the organization
 * owes, the same way its close will. Reads the ledger, so it runs before billing locks are taken;
 * {@link applySponsoredTeamLimitTx} settles it under them only while that period is still unclosed.
 */
export async function measureSponsoredTeamOwed(
  organizationId: string
): Promise<SponsoredTeamOwed | null> {
  const governing = await getGoverningSponsoredTeam(db, organizationId)
  if (!governing) return null
  const unclosed = await measureUnclosedOrgOverage(governing)
  if (!unclosed) return null
  return { subscriptionId: governing.id, periodStart: unclosed.periodStart, owed: unclosed.overage }
}

/**
 * How a sponsored Team's limit is set. `addedCredit` is the prepaid credit the caller just added
 * (a purchase or an admin grant; 0 when it added none). Credit added after the rollover funds only
 * new usage, so an unclosed period never takes it, and the limit rises by all of it. Required, so
 * no path that adds credit can leave it out. `onlySubscriptionId` changes nothing unless that
 * subscription is the one governing.
 */
export interface SponsoredTeamLimitOptions {
  addedCredit: number
  onlySubscriptionId?: string
}

/**
 * What {@link applySponsoredTeamLimitTx} did: set the limit, found no sponsored Team governing
 * (or another subscription than the one asked about), or found a close pending that the
 * measurement it was given does not cover, in which case it changed nothing.
 */
type SponsoredTeamLimitOutcome = 'applied' | 'not-governing' | 'unmeasured'

type GoverningSponsoredTeam = NonNullable<
  Awaited<ReturnType<typeof getOrganizationSubscription>>
> & {
  sponsorship: SubscriptionSponsorship
}

/** The sponsored Team that governs the organization, or null when none does. */
async function getGoverningSponsoredTeam(
  executor: DbOrTx,
  organizationId: string
): Promise<GoverningSponsoredTeam | null> {
  const governing = await getOrganizationSubscription(organizationId, {
    executor,
    onError: 'throw',
  })
  if (!governing?.sponsorship) return null
  if (billingPolicy(governing, governing.sponsorship).sponsorship !== 'team') return null
  return { ...governing, sponsorship: governing.sponsorship }
}

/**
 * Settles a sponsored Team's elapsed period at its rollover and sets its limit to its allowance
 * plus its prepaid credit, exactly.
 *
 * While the elapsed period waits to close, what it owes is taken from the credit now rather than at
 * the close, so the balance never still holds money an earlier period used and the limit never
 * counts it twice. The settlement is recorded on the sponsorship for the period it belongs to
 * (`rolloverSettledPeriodStart`, `rolloverSettledAmount`), and each call takes only what the period
 * owes beyond it: a repeat or an older measurement takes nothing, and a settlement left from an
 * earlier period counts as none. What the credit cannot cover is absorbed, since a sponsored Team
 * has no card to charge; credit added later funds only new usage, so `addedCredit` (credit just
 * added, such as a purchase) is left out of what the period may take.
 *
 * With a close pending and no measurement of that period, it changes nothing and reports
 * `unmeasured`: writing allowance plus credit then would release credit the period owes.
 *
 * Runs inside a transaction that holds the organization mutation lock and the organization row,
 * which cycle close also holds while it settles.
 */
export async function applySponsoredTeamLimitTx(
  tx: DbTransaction,
  organizationId: string,
  measured: SponsoredTeamOwed | null,
  { addedCredit, onlySubscriptionId }: SponsoredTeamLimitOptions
): Promise<SponsoredTeamLimitOutcome> {
  const governing = await getGoverningSponsoredTeam(tx, organizationId)
  if (!governing) return 'not-governing'
  if (onlySubscriptionId !== undefined && governing.id !== onlySubscriptionId) {
    return 'not-governing'
  }
  const periodStart = governing.periodStart
  const closePending =
    governing.lastClosedPeriodStart !== null &&
    periodStart !== null &&
    governing.lastClosedPeriodStart.getTime() < periodStart.getTime()
  if (closePending) {
    if (
      measured === null ||
      measured.subscriptionId !== governing.id ||
      measured.periodStart.getTime() !== periodStart.getTime()
    ) {
      return 'unmeasured'
    }
    await settleSponsoredRolloverTx(tx, organizationId, governing, measured.owed, addedCredit)
  }
  await writeSponsoredTeamLimitTx(tx, organizationId, governing, sql`${organization.creditBalance}`)
  return 'applied'
}

async function writeSponsoredTeamLimitTx(
  tx: DbTransaction,
  organizationId: string,
  governing: GoverningSponsoredTeam,
  credit: SQL
): Promise<void> {
  // The allowance covers the seats the sponsorship was issued with, whatever the row drifted to.
  const planBase = toDecimal(
    getOrgIncludedUsageDollars({
      ...governing,
      seats: sponsoredSeatCount(governing, governing.sponsorship) ?? governing.seats,
    })
  ).toString()
  await tx
    .update(organization)
    .set({ orgUsageLimit: sql`${planBase}::numeric + ${credit}`, updatedAt: new Date() })
    .where(eq(organization.id, organizationId))
}

async function settleSponsoredRolloverTx(
  tx: DbTransaction,
  organizationId: string,
  governing: GoverningSponsoredTeam,
  owed: number,
  addedCredit: number
): Promise<void> {
  const periodStart = governing.periodStart
  if (!periodStart) return
  const { sponsorship } = governing
  const settled =
    sponsorship.rolloverSettledPeriodStart?.getTime() === periodStart.getTime()
      ? toDecimal(sponsorship.rolloverSettledAmount)
      : toDecimal(0)
  const unsettled = toDecimal(owed).minus(settled)
  if (unsettled.lte(0)) return
  const [org] = await tx
    .select({ creditBalance: organization.creditBalance })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  const balance = toDecimal(org?.creditBalance)
  // Credit added since the rollover funds only new usage, so the period settles from the rest.
  const heldBefore = Decimal.max(0, balance.minus(addedCredit))
  const taken = Decimal.min(heldBefore, unsettled)
  await tx
    .update(organization)
    .set({ creditBalance: toFixedString(balance.minus(taken)) })
    .where(eq(organization.id, organizationId))
  await tx
    .update(subscriptionSponsorship)
    .set({
      rolloverSettledPeriodStart: periodStart,
      rolloverSettledAmount: toFixedString(settled.plus(unsettled)),
      updatedAt: new Date(),
    })
    .where(eq(subscriptionSponsorship.subscriptionId, governing.id))
  logger.info('Settled sponsored Team rollover from prepaid credit', {
    organizationId,
    subscriptionId: governing.id,
    owed,
    taken: toNumber(taken),
    absorbed: toNumber(unsettled.minus(taken)),
  })
}

/** Measurements a limit sync takes before holding all credit until a later sync settles it. */
const SPONSORED_TEAM_MEASURE_ATTEMPTS = 3

/**
 * Settles and sets the limit of the sponsored Team governing the organization, as
 * {@link applySponsoredTeamLimitTx} describes (with `addedCredit` left out of the settlement),
 * measuring again when the period rolled while it
 * measured. If no measurement covers the pending close after a few attempts, it holds all credit
 * (allowance only) rather than release any the period owes; the next sync settles it. Returns
 * false, changing nothing, when no sponsored Team governs the organization or when one other than
 * `onlySubscriptionId` does.
 */
export async function syncSponsoredTeamLimit(
  organizationId: string,
  options: SponsoredTeamLimitOptions
): Promise<boolean> {
  const { onlySubscriptionId } = options
  for (let attempt = 1; attempt <= SPONSORED_TEAM_MEASURE_ATTEMPTS; attempt++) {
    const measured = await measureSponsoredTeamOwed(organizationId)
    const outcome = await db.transaction(async (tx) => {
      await lockOrganizationForSponsoredLimitTx(tx, organizationId)
      return applySponsoredTeamLimitTx(tx, organizationId, measured, options)
    })
    if (outcome !== 'unmeasured') return outcome === 'applied'
  }
  logger.warn('Holding sponsored Team credit until its pending close can be measured', {
    organizationId,
  })
  return db.transaction(async (tx) => {
    await lockOrganizationForSponsoredLimitTx(tx, organizationId)
    return holdSponsoredTeamCreditTx(tx, organizationId, onlySubscriptionId)
  })
}

/**
 * Sets a sponsored Team's limit to its allowance alone, holding all of its credit: the
 * conservative limit while a pending close cannot be measured. Returns false, changing nothing,
 * when no sponsored Team governs the organization or when one other than `onlySubscriptionId`
 * does. Runs under the same locks as {@link applySponsoredTeamLimitTx}.
 */
export async function holdSponsoredTeamCreditTx(
  tx: DbTransaction,
  organizationId: string,
  onlySubscriptionId?: string
): Promise<boolean> {
  const governing = await getGoverningSponsoredTeam(tx, organizationId)
  if (!governing) return false
  if (onlySubscriptionId !== undefined && governing.id !== onlySubscriptionId) return false
  await writeSponsoredTeamLimitTx(tx, organizationId, governing, sql`0`)
  return true
}

async function lockOrganizationForSponsoredLimitTx(
  tx: DbTransaction,
  organizationId: string
): Promise<void> {
  await acquireOrganizationMutationLock(tx, organizationId)
  // Cycle close holds this row while it spends credit and moves the close marker, so the marker
  // read under it sees a close that committed while this waited.
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('update')
}
