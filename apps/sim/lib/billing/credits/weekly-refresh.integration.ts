/**
 * The single read behind the usage gate and the organization billing summary, against real
 * PostgreSQL: it must report the same ledger total and weekly refresh as the two separate reads
 * cycle close bills from, or the usage an admin sees drifts from the usage they are billed for.
 * Every case runs on the ledger and then on the usage cost rollup, which must give the same answer.
 */
import { db } from '@sim/db'
import { usageLog, usageLogCostRollupState, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type BillingEntity, getBillingPeriodUsageCost } from '@/lib/billing/core/usage-log'
import {
  computeBillingPeriodUsageWithWeeklyRefresh,
  computeWeeklyRefreshConsumed,
} from '@/lib/billing/credits/weekly-refresh'
import {
  readRolledUpWeeks,
  refreshWeeks,
  USAGE_ROLLUP_STATE_IDS,
} from '@/lib/billing/usage-rollup/read'

const DAY_MS = 86_400_000
const userId = `weekly-refresh-${generateId()}`
const payer: BillingEntity = { type: 'organization', id: `weekly-refresh-org-${generateId()}` }
const otherPayer: BillingEntity = { type: 'organization', id: `weekly-refresh-org-${generateId()}` }
/** An ended 30-day Stripe period, so a row written after it closed is a straggler. */
const periodStart = new Date(Date.now() - 32 * DAY_MS)
const periodEnd = new Date(periodStart.getTime() + 30 * DAY_MS)
const at = (days: number) => new Date(periodStart.getTime() + days * DAY_MS)
const stripePeriod = { start: periodStart, end: periodEnd, source: 'stripe' as const }

async function writeUsage(
  entity: BillingEntity,
  cost: string,
  createdAt: Date,
  stamp: { start: Date; end: Date } = { start: periodStart, end: periodEnd }
) {
  await db.insert(usageLog).values({
    id: generateId(),
    userId,
    category: 'model',
    source: 'workflow',
    description: 'weekly refresh fixture',
    cost,
    billingEntityType: entity.type,
    billingEntityId: entity.id,
    billingPeriodStart: stamp.start,
    billingPeriodEnd: stamp.end,
    createdAt,
  })
}

async function setRollupReads(readsEnabled: boolean) {
  for (const id of USAGE_ROLLUP_STATE_IDS) {
    const values = { backfillCompletedAt: new Date(), readsEnabled }
    await db
      .insert(usageLogCostRollupState)
      .values({ id, ...values })
      .onConflictDoUpdate({ target: usageLogCostRollupState.id, set: values })
  }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Weekly Refresh',
    email: `${userId}@weekly-refresh.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  // Week 0 spends past a one-seat allowance.
  await writeUsage(payer, '20', at(1))
  await writeUsage(payer, '30', at(2))
  await writeUsage(payer, '4', at(8))
  // Same period start, different end: consumes week 1's refresh but is outside the ledger total.
  await writeUsage(payer, '7', at(9), { start: periodStart, end: at(365) })
  // Written after the period closed: billed to it, so it consumes the final week's refresh.
  await writeUsage(payer, '6', at(31))
  // Stamped to other periods: outside the Stripe total and the refresh, though one sits in time.
  await writeUsage(payer, '100', at(-5), { start: at(-30), end: periodStart })
  await writeUsage(payer, '9', at(15), { start: at(-30), end: periodStart })
  await writeUsage(otherPayer, '1000', at(3))
})

afterAll(async () => {
  // Rollup reads are on in a new database, which is what later files in this worker expect.
  await setRollupReads(true)
  await db.delete(usageLog).where(inArray(usageLog.billingEntityId, [payer.id, otherPayer.id]))
  await db.delete(user).where(eq(user.id, userId))
})

describe.each([
  { source: 'the ledger', readsEnabled: false },
  { source: 'the rollup', readsEnabled: true },
])('billing period usage with weekly refresh in one read of $source', ({ readsEnabled }) => {
  beforeAll(async () => {
    await setRollupReads(readsEnabled)
    const served = await db.transaction((tx) =>
      readRolledUpWeeks(tx, payer, refreshWeeks(periodStart, periodEnd))
    )
    expect(served !== null).toBe(readsEnabled)
  })

  it.each([
    {
      name: 'a Stripe period',
      billingPeriod: stripePeriod,
      refreshPeriodStart: periodStart,
      seats: 1,
      // Refresh: min(50, 10) + min(4 + 7, 10) + min(6, 10).
      expected: { ledgerUsage: 60, refreshConsumed: 26 },
    },
    {
      name: 'a Stripe period with three seats',
      billingPeriod: stripePeriod,
      refreshPeriodStart: periodStart,
      seats: 3,
      // Refresh: min(50, 30) + min(11, 30) + min(6, 30).
      expected: { ledgerUsage: 60, refreshConsumed: 47 },
    },
    {
      name: 'a reporting window that cuts across the Stripe period',
      billingPeriod: { start: at(5), end: new Date(), source: 'reporting' as const },
      refreshPeriodStart: periodStart,
      seats: 1,
      // Ledger by creation time: 4 + 7 + 9 + 6. Refresh still by the period stamp.
      expected: { ledgerUsage: 26, refreshConsumed: 26 },
    },
    {
      name: 'a refresh window that has not opened',
      billingPeriod: stripePeriod,
      refreshPeriodStart: new Date(Date.now() + DAY_MS),
      seats: 1,
      expected: { ledgerUsage: 60, refreshConsumed: 0 },
    },
  ])(
    'matches the separate ledger and refresh reads for $name',
    async ({ billingPeriod, refreshPeriodStart, seats, expected }) => {
      const weeklyRefreshDollars = 10
      const combined = await computeBillingPeriodUsageWithWeeklyRefresh({
        billingEntity: payer,
        billingPeriod,
        refreshPeriodStart,
        refreshPeriodEnd: periodEnd,
        weeklyRefreshDollars,
        seats,
      })
      const separate = {
        ledgerUsage: await getBillingPeriodUsageCost(payer, billingPeriod),
        refreshConsumed: await computeWeeklyRefreshConsumed({
          billingEntity: payer,
          periodStart: refreshPeriodStart,
          periodEnd,
          weeklyRefreshDollars,
          seats,
        }),
      }

      expect(combined).toEqual(expected)
      expect(separate).toEqual(expected)
    }
  )
})
