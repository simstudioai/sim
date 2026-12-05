import { organization, organizationCreditPeriod, usageLog } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { BILLING_LOCK_TIMEOUT_MS, USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'
import { debitOrganizationCredits } from '@/lib/billing/credits/attribution'
import { Decimal, toDecimal } from '@/lib/billing/utils/decimal'
import type { DbTransaction } from '@/lib/db/types'

/** Trusted original allowance terms; callers resolve them from sponsorship storage, never access state. */
export interface OrganizationCreditPeriodContext {
  organizationId: string
  accountingIdentity: string
  period: { start: Date; end: Date }
  includedUsageDollars: string | number
  weeklyRefreshDollars: string | number
  seats: number
}

/**
 * Settles observed sponsored usage, including legacy credit consumption and absorbed overshoot.
 * This is not producer completion: grant removal additionally requires all producer receipts.
 * Caller owns the transaction; organization -> period receipt -> grant rows is the lock order.
 */
export async function settleOrganizationCreditPeriod(
  tx: DbTransaction,
  context: OrganizationCreditPeriodContext
) {
  const { organizationId, accountingIdentity, period, seats } = context
  const included = toDecimal(context.includedUsageDollars)
  const refresh = toDecimal(context.weeklyRefreshDollars)
  const duration = period.end.getTime() - period.start.getTime()
  if (
    !accountingIdentity ||
    accountingIdentity.length > 200 ||
    !Number.isSafeInteger(seats) ||
    seats <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 370 * 86400_000 ||
    !included.isFinite() ||
    included.isNegative() ||
    !refresh.isFinite() ||
    refresh.isNegative()
  )
    throw new Error('Invalid original accounting period')
  await tx.execute(
    sql`select set_config('lock_timeout', ${`${BILLING_LOCK_TIMEOUT_MS}ms`}, true), set_config('statement_timeout', ${`${USAGE_LEDGER_STATEMENT_TIMEOUT_MS}ms`}, true)`
  )
  const [org] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('update')
  if (!org) throw new Error('Accounting payer no longer exists')
  await tx
    .insert(organizationCreditPeriod)
    .values({
      id: generateId(),
      organizationId,
      claimedOrganizationId: organizationId,
      accountingIdentity,
      periodStart: period.start,
      periodEnd: period.end,
      includedUsage: included.toString(),
      weeklyRefresh: refresh.toString(),
      seats,
    })
    .onConflictDoNothing()
  const key = and(
    eq(organizationCreditPeriod.claimedOrganizationId, organizationId),
    eq(organizationCreditPeriod.accountingIdentity, accountingIdentity),
    eq(organizationCreditPeriod.periodStart, period.start)
  )
  const [receipt] = await tx.select().from(organizationCreditPeriod).where(key).for('update')
  if (
    !receipt ||
    receipt.organizationId !== organizationId ||
    receipt.periodEnd.getTime() !== period.end.getTime() ||
    receipt.seats !== seats ||
    !included.eq(receipt.includedUsage) ||
    !refresh.eq(receipt.weeklyRefresh)
  )
    throw new Error('Original accounting period terms changed')

  await tx.execute(
    sql`select set_config('statement_timeout', ${`${USAGE_LEDGER_STATEMENT_TIMEOUT_MS}ms`}, true)`
  )
  const startEpoch = Math.floor(period.start.getTime() / 1000)
  const endEpoch = Math.floor(period.end.getTime() / 1000)
  const rows = await tx
    .select({
      week: sql<number>`FLOOR((LEAST(GREATEST(EXTRACT(EPOCH FROM ${usageLog.createdAt}), ${startEpoch}), ${endEpoch - 1}) - ${startEpoch}) / 604800)`.as(
        'week'
      ),
      cost: sql<string>`SUM(${usageLog.cost})`,
    })
    .from(usageLog)
    .where(
      and(
        eq(usageLog.billingEntityType, 'organization'),
        eq(usageLog.billingEntityId, organizationId),
        eq(usageLog.billingPeriodStart, period.start),
        eq(usageLog.billingPeriodEnd, period.end),
        sql`${usageLog.metadata}->>'billingPeriodSource' = 'sponsorship'`
      )
    )
    .groupBy(sql`week`)
  let afterRefresh = toDecimal(0)
  const weeklyAllowance = refresh.times(seats)
  for (const row of rows)
    afterRefresh = afterRefresh.plus(Decimal.max(0, toDecimal(row.cost).minus(weeklyAllowance)))
  const owed = Decimal.max(0, afterRefresh.minus(included))
  const settled = toDecimal(receipt.creditsApplied).plus(receipt.absorbedOverage)
  if (owed.lt(settled)) throw new Error('Accounting period usage decreased after settlement')
  const newOwed = owed.minus(settled)
  const applied = toDecimal(
    await debitOrganizationCredits(tx, organizationId, newOwed.toString(), 'sponsored_period')
  )
  const absorbed = newOwed.minus(applied)
  const creditsApplied = toDecimal(receipt.creditsApplied).plus(applied).toString()
  const absorbedOverage = toDecimal(receipt.absorbedOverage).plus(absorbed).toString()
  await tx
    .update(organizationCreditPeriod)
    .set({ creditsApplied, absorbedOverage, updatedAt: new Date() })
    .where(key)
  return {
    creditsApplied,
    absorbedOverage,
    overageOwed: owed.toString(),
    usageAfterRefresh: afterRefresh.toNumber(),
  }
}
