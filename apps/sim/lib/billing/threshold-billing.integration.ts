/**
 * Organization threshold settlement against real PostgreSQL row locks: concurrent charges past a
 * crossing invoice it once, a membership change that leaves the amount alone (a bulk import)
 * still settles, one that moves the amount refuses, and a charge with nothing new to bill never
 * waits on the settlement locks.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  outboxEvent,
  subscription,
  usageLog,
  user,
  userStats,
} from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { withUtcTimestamps } from '@sim/db/timestamps'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
import { DEFAULT_OVERAGE_THRESHOLD } from '@/lib/billing/constants'
import { computeOrgOverageAmount } from '@/lib/billing/core/billing'
import { getBillingPeriodUsageCost } from '@/lib/billing/core/usage-log'
import { checkAndBillPayerOverageThreshold } from '@/lib/billing/threshold-billing'
import { OUTBOX_EVENT_TYPES } from '@/lib/billing/webhooks/outbox-events'

const DAY_MS = 86_400_000
const SETTLEMENT_TEST_TIMEOUT_MS = 30_000

/** A second connection that holds locks the settlement waits behind. */
const blocker = postgres(
  readTestDatabaseUrl(),
  withUtcTimestamps({
    max: 2,
    prepare: false,
    fetch_types: false,
    connection: {},
    onnotice: () => {},
  })
)

const userIds: string[] = []
const organizationIds: string[] = []

afterAll(async () => {
  try {
    if (organizationIds.length > 0) {
      await db
        .delete(outboxEvent)
        .where(
          and(
            eq(outboxEvent.eventType, OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE),
            inArray(sql`${outboxEvent.payload} -> 'metadata' ->> 'organizationId'`, organizationIds)
          )
        )
      await db.delete(member).where(inArray(member.organizationId, organizationIds))
      await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
      await db.delete(organization).where(inArray(organization.id, organizationIds))
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds))
    }
  } finally {
    await blocker.end()
  }
})

async function createUser(label: string): Promise<string> {
  const id = `threshold-${label}-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: label,
    email: `${id}@threshold.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: id })
  userIds.push(id)
  return id
}

/** A Team organization one day into its period, with its previous period already closed. */
async function createTeamOrganization() {
  const organizationId = `threshold-org-${generateId()}`
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Threshold Org', slug: organizationId })
  organizationIds.push(organizationId)
  const ownerId = await createUser('owner')
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: ownerId, role: 'owner' })

  const periodStart = new Date(Date.now() - DAY_MS)
  const periodEnd = new Date(periodStart.getTime() + 30 * DAY_MS)
  const subscriptionId = generateId()
  await db.insert(subscription).values({
    id: subscriptionId,
    plan: 'team_6000',
    referenceId: organizationId,
    status: 'active',
    seats: 1,
    billingInterval: 'month',
    stripeSubscriptionId: `sub_${subscriptionId}`,
    stripeCustomerId: `cus_${subscriptionId}`,
    periodStart,
    periodEnd,
    lastClosedPeriodStart: periodStart,
  })
  return { organizationId, ownerId, subscriptionId, periodStart, periodEnd }
}

type TeamOrganization = Awaited<ReturnType<typeof createTeamOrganization>>

async function recordUsage(org: TeamOrganization, cost: number) {
  await db.insert(usageLog).values({
    id: generateId(),
    userId: org.ownerId,
    category: 'model',
    source: 'workflow',
    description: 'threshold settlement test',
    cost: String(cost),
    billingEntityType: 'organization',
    billingEntityId: org.organizationId,
    billingPeriodStart: org.periodStart,
    billingPeriodEnd: org.periodEnd,
    createdAt: new Date(),
  })
}

/** The overage the subscription owes now, priced the way settlement prices it. */
async function owedOverage(org: TeamOrganization): Promise<number> {
  const [row] = await db.select().from(subscription).where(eq(subscription.id, org.subscriptionId))
  const { totalOverage } = await computeOrgOverageAmount({
    subscription: row,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    organizationId: org.organizationId,
    pooledLedgerUsage: await getBillingPeriodUsageCost(
      { type: 'organization', id: org.organizationId },
      { start: org.periodStart, end: org.periodEnd }
    ),
  })
  return totalOverage
}

async function invoicedCents(org: TeamOrganization): Promise<number[]> {
  const rows = await db
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, OUTBOX_EVENT_TYPES.STRIPE_THRESHOLD_OVERAGE_INVOICE),
        sql`${outboxEvent.payload} -> 'metadata' ->> 'organizationId' = ${org.organizationId}`
      )
    )
  return rows.map((row) => (row.payload as { amountCents: number }).amountCents)
}

async function billedTracker(org: TeamOrganization): Promise<number> {
  const [stats] = await db
    .select({ billed: userStats.billedOverageThisPeriod })
    .from(userStats)
    .where(eq(userStats.userId, org.ownerId))
  return Number(stats?.billed)
}

function settle(org: TeamOrganization) {
  return checkAndBillPayerOverageThreshold(
    { type: 'organization', id: org.organizationId },
    { onError: 'throw' }
  )
}

/** Sessions in this worker's database waiting on a row lock. */
async function lockWaiters(): Promise<number> {
  const [row] = await blocker`
    SELECT count(*)::int AS waiting FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`
  return row.waiting
}

async function waitForLockWaiters(count: number) {
  const deadline = Date.now() + 2_000
  while ((await lockWaiters()) < count) {
    if (Date.now() > deadline) throw new Error(`Fewer than ${count} settlements reached the lock`)
    await sleep(10)
  }
}

/**
 * Holds the organization row lock (taken last in settlement, after the owner's rows) until
 * `whileHeld` returns, so every settlement started before it has priced its amount and waits.
 */
async function withOrganizationLocked(
  org: TeamOrganization,
  whileHeld: (tx: postgres.TransactionSql) => Promise<void>
) {
  await blocker.begin(async (tx) => {
    await tx`SELECT id FROM organization WHERE id = ${org.organizationId} FOR UPDATE`
    await whileHeld(tx)
  })
}

async function addMemberInTx(tx: postgres.TransactionSql, org: TeamOrganization) {
  const userId = `threshold-joiner-${generateId()}`
  userIds.push(userId)
  await tx`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
    VALUES (${userId}, 'joiner', ${`${userId}@threshold.test`}, true, now(), now())`
  await tx`INSERT INTO member (id, organization_id, user_id, role, created_at)
    VALUES (${generateId()}, ${org.organizationId}, ${userId}, 'member', now())`
}

describe('organization threshold settlement', () => {
  it(
    'invoices a crossing once when concurrent charges settle while members join',
    async () => {
      const org = await createTeamOrganization()
      await recordUsage(org, 1_000)
      const owed = await owedOverage(org)
      expect(owed).toBeGreaterThanOrEqual(DEFAULT_OVERAGE_THRESHOLD)

      const concurrentCharges = 4
      let settlements: Promise<PromiseSettledResult<unknown>[]> | undefined
      await withOrganizationLocked(org, async (tx) => {
        settlements = Promise.allSettled(
          Array.from({ length: concurrentCharges }, () => settle(org))
        )
        await waitForLockWaiters(concurrentCharges)
        await addMemberInTx(tx, org)
      })
      const results = await settlements
      expect(results?.map((result) => result.status)).toEqual(
        Array(concurrentCharges).fill('fulfilled')
      )
      expect(await invoicedCents(org)).toEqual([Math.round(owed * 100)])
      expect(await billedTracker(org)).toBeCloseTo(owed, 6)

      await recordUsage(org, 150)
      const owedAfterSecondCrossing = await owedOverage(org)
      await Promise.all(Array.from({ length: concurrentCharges }, () => settle(org)))

      expect((await invoicedCents(org)).sort((a, b) => a - b)).toEqual(
        [Math.round(owed * 100), Math.round((owedAfterSecondCrossing - owed) * 100)].sort(
          (a, b) => a - b
        )
      )
      expect(await billedTracker(org)).toBeCloseTo(owedAfterSecondCrossing, 6)
    },
    SETTLEMENT_TEST_TIMEOUT_MS
  )

  it(
    'refuses a settlement whose seat count changed after it priced the overage',
    async () => {
      const org = await createTeamOrganization()
      await recordUsage(org, 1_000)
      // The join committed first; its seat reconcile commits while the settlement waits.
      await db.insert(member).values({
        id: generateId(),
        organizationId: org.organizationId,
        userId: await createUser('joiner'),
        role: 'member',
      })

      let settlement: Promise<unknown> | undefined
      await withOrganizationLocked(org, async (tx) => {
        settlement = settle(org)
        settlement.catch(() => {})
        await waitForLockWaiters(1)
        await tx`UPDATE subscription SET seats = 2 WHERE id = ${org.subscriptionId}`
      })

      await expect(settlement).rejects.toMatchObject({ code: 'concurrent_state_change' })
      expect(await invoicedCents(org)).toEqual([])
      expect(await billedTracker(org)).toBe(0)

      const owedAtTwoSeats = await owedOverage(org)
      await settle(org)
      expect(await invoicedCents(org)).toEqual([Math.round(owedAtTwoSeats * 100)])
    },
    SETTLEMENT_TEST_TIMEOUT_MS
  )

  it(
    'never waits on the settlement locks for a charge with nothing new to invoice',
    async () => {
      const org = await createTeamOrganization()
      await recordUsage(org, 1_000)
      await settle(org)
      expect(await invoicedCents(org)).toHaveLength(1)
      await recordUsage(org, 1)

      await blocker.begin(async (tx) => {
        await tx`SELECT id FROM user_stats WHERE user_id = ${org.ownerId} FOR UPDATE`
        await expect(settle(org)).resolves.toBeUndefined()
      })
      expect(await invoicedCents(org)).toHaveLength(1)
    },
    SETTLEMENT_TEST_TIMEOUT_MS
  )
})
