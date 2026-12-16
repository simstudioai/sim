/**
 * The organization billing summary's usage read against real PostgreSQL, through the route: a
 * ledger read that cannot finish in time, or that keeps failing transiently, costs the summary its
 * usage figure, not the whole response.
 */
import { db } from '@sim/db'
import { member, organization, subscription, usageLog, user } from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import postgres from 'postgres'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { ledgerFailure } = vi.hoisted(() => {
  process.env.BILLING_ENABLED = 'true'
  process.env.NEXT_PUBLIC_FORCE_HOSTED = 'true'
  process.env.ACCESS_CONTROL_ENABLED = 'false'
  return { ledgerFailure: { code: null as string | null } }
})

/** A short budget, so a blocked read shows the summary answering at its budget, far under 5 s. */
vi.mock('@/lib/billing/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/constants')>()),
  BILLING_SUMMARY_USAGE_BUDGET_MS: 1_000,
}))

/**
 * `ledgerFailure.code` makes every transaction on the primary fail with that SQLSTATE from the
 * server before it reads; the summary's only transaction is its bounded ledger read. The wrapped
 * client still counts as the primary pool, so reporting windows keep their shared cache.
 */
vi.mock('@sim/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sim/db')>()
  const { sql } = await import('drizzle-orm')
  const transaction: (typeof actual.db)['transaction'] = (callback, options) =>
    actual.db.transaction(async (tx) => {
      if (ledgerFailure.code) {
        await tx.execute(
          sql.raw(
            `DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '${ledgerFailure.code}', MESSAGE = 'fixture ledger failure'; END $$`
          )
        )
      }
      return callback(tx)
    }, options)
  const db = new Proxy(actual.db, {
    get: (target, property, receiver) =>
      property === 'transaction' ? transaction : Reflect.get(target, property, receiver),
  })
  return {
    ...actual,
    db,
    isPrimaryPoolClient: (executor: object) =>
      executor === db || actual.isPrimaryPoolClient(executor),
  }
})
vi.mock('@/lib/auth', () => authMock)

import { GET } from '@/app/api/organizations/[id]/billing-summary/route'

const DAY_MS = 86_400_000
const organizationIds: string[] = []
const ownerIds: string[] = []
/** The period every payer's usage falls in; a reporting window opens on the same day. */
const periodStart = new Date(new Date(Date.now() - 10 * DAY_MS).toISOString().slice(0, 10))
const periodEnd = new Date(periodStart.getTime() + 28 * DAY_MS)

/**
 * One payer per way the summary sums usage. `team`: two seats of a $10 weekly refresh, in one
 * scan. `reporting`: an Enterprise contract with a monthly reporting window, through the shared
 * reporting-usage cache. `stripe`: an Enterprise contract with no reporting window, a plain sum
 * over its Stripe period.
 */
const PAYERS = {
  team: { plan: 'team_6000', seats: 2, reportingWindow: false },
  reporting: { plan: 'enterprise', seats: 1, reportingWindow: true },
  stripe: { plan: 'enterprise', seats: 1, reportingWindow: false },
} as const

/**
 * An organization on `kind`'s plan that spent `firstWeek` dollars in its first week and $8 in its
 * second, read by its owner.
 */
async function createPayer(kind: keyof typeof PAYERS, firstWeek = '35'): Promise<string> {
  const { plan, seats, reportingWindow } = PAYERS[kind]
  const organizationId = `billing-summary-${kind}-${generateId()}`
  const ownerId = `billing-summary-owner-${generateId()}`
  organizationIds.push(organizationId)
  ownerIds.push(ownerId)
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Billing Summary Owner',
    email: `${ownerId}@billing-summary.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: ownerId },
    session: { id: `billing-summary-session-${ownerId}` },
  })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Billing Summary', slug: organizationId, createdAt: now })
  await db
    .insert(member)
    .values({ id: generateId(), userId: ownerId, organizationId, role: 'owner', createdAt: now })
  await db.insert(subscription).values({
    id: generateId(),
    plan,
    referenceId: organizationId,
    status: 'active',
    seats,
    // An Enterprise row must carry its contract terms (`check_enterprise_metadata`).
    metadata:
      plan === 'enterprise'
        ? {
            plan,
            referenceId: organizationId,
            seats,
            ...(reportingWindow
              ? {
                  reportingPeriodAnchorDate: periodStart.toISOString().slice(0, 10),
                  reportingPeriodInterval: 'month',
                }
              : {}),
          }
        : null,
    billingInterval: 'month',
    stripeSubscriptionId: `sub_${generateId()}`,
    periodStart,
    periodEnd,
  })
  for (const [cost, day] of [
    [firstWeek, 1],
    ['8', 8],
  ] as const) {
    await db.insert(usageLog).values({
      id: generateId(),
      userId: ownerId,
      category: 'model',
      source: 'workflow',
      description: 'billing summary fixture',
      cost,
      billingEntityType: 'organization',
      billingEntityId: organizationId,
      billingPeriodStart: periodStart,
      billingPeriodEnd: periodEnd,
      createdAt: new Date(periodStart.getTime() + day * DAY_MS),
    })
  }
  return organizationId
}

async function readSummary(organizationId: string) {
  const response = await GET(
    new NextRequest(`http://localhost:3000/api/organizations/${organizationId}/billing-summary`),
    createRouteContext({ id: organizationId })
  )
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  ledgerFailure.code = null
})

afterAll(async () => {
  await db.delete(usageLog).where(inArray(usageLog.billingEntityId, organizationIds))
  await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
  await db.delete(member).where(inArray(member.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, ownerIds))
})

describe('organization billing summary usage', () => {
  it.each([
    // $43 less min(35, 20) + min(8, 20) refreshed.
    { kind: 'team', firstWeek: '35', usage: 15 },
    { kind: 'reporting', firstWeek: '35', usage: 43 },
    { kind: 'stripe', firstWeek: '35', usage: 43 },
    // A ledger that nets below zero still fits the contract's floor.
    { kind: 'stripe', firstWeek: '-50', usage: 0 },
  ] as const)(
    'reports $usage for the $kind payer whose first week cost $firstWeek',
    async ({ kind, firstWeek, usage }) => {
      const { status, body } = await readSummary(await createPayer(kind, firstWeek))

      expect(status).toBe(200)
      expect(body.data.totalCurrentUsage).toBe(usage)
    }
  )

  it.each([
    { kind: 'team', readEndsAtBudget: true },
    { kind: 'stripe', readEndsAtBudget: true },
    // The shared reporting sum keeps running on purpose, to fill the cache for the next view.
    { kind: 'reporting', readEndsAtBudget: false },
  ] as const)(
    'answers inside five seconds with usage unknown while the $kind ledger cannot be read',
    async ({ kind, readEndsAtBudget }) => {
      const organizationId = await createPayer(kind)
      const blocker = postgres(readTestDatabaseUrl(), { max: 1, onnotice: () => undefined })
      try {
        await blocker.begin(async (tx) => {
          await tx`LOCK TABLE usage_log IN ACCESS EXCLUSIVE MODE`
          const startedAt = Date.now()
          const { status, body } = await readSummary(organizationId)

          expect(Date.now() - startedAt).toBeLessThan(5_000)
          expect(status).toBe(200)
          expect(body.data).toMatchObject({
            organizationId,
            subscriptionPlan: PAYERS[kind].plan,
            totalCurrentUsage: null,
          })
          // The database ends the read at the budget too, rather than leaving it holding a
          // connection for the ledger's own 60 s.
          if (readEndsAtBudget) {
            await vi.waitFor(
              async () => {
                const [{ waiting }] = await tx<{ waiting: number }[]>`
                  SELECT count(*)::int AS waiting FROM pg_stat_activity
                  WHERE datname = current_database() AND wait_event_type = 'Lock'`
                expect(waiting).toBe(0)
              },
              { timeout: 1_000, interval: 50 }
            )
          }
        })
      } finally {
        await blocker.end()
      }
    }
  )

  it.each([
    {
      name: 'usage unknown when the read keeps failing with a retryable error',
      code: '40001',
      expected: { status: 200, body: { data: { totalCurrentUsage: null } } },
    },
    {
      name: 'an error when the read is broken rather than slow',
      code: '42P01',
      expected: { status: 500 },
    },
  ])('answers with $name', async ({ code, expected }) => {
    const organizationId = await createPayer('team')
    ledgerFailure.code = code

    expect(await readSummary(organizationId)).toMatchObject(expected)
  })
})
