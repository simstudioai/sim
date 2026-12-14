/**
 * Cost callbacks against real PostgreSQL: a direct-v1 run that outlives its admitted Stripe period
 * records its later spend in the payer's current period, so the closed period is never topped up
 * after its invoice, and spend after the payer's terminal settlement, or past the request's period
 * row limit, is refused for reconciliation. A free payer's callback that takes it past its limit
 * pauses the run even while an earlier admission is cached, and a paid payer keeps the cached
 * admission. A run admitted under a reporting period keeps recording after its contract moves to
 * self-serve. Only the internal-key check is stubbed.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  project,
  subscription,
  usageLog,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
vi.mock('@/lib/mothership/request/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/request/http')>()),
  checkInternalApiKey: () => ({ success: true }),
}))

import {
  BILLING_ACCOUNT_DECISION_HEADER,
  BILLING_ATTRIBUTION_HEADER,
  type BillingAttributionSnapshot,
  serializeAccountBillingDecisionHeader,
  serializeBillingAttributionHeader,
} from '@/lib/billing/core/attribution'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { claimTerminalPeriod } from '@/lib/billing/cycle-close'
import { POST } from '@/app/api/billing/update-cost/route'

const DAY_MS = 24 * 60 * 60 * 1000
const userIds: string[] = []
const organizationIds: string[] = []

afterAll(async () => {
  if (userIds.length === 0) return
  await db.delete(usageLog).where(inArray(usageLog.userId, userIds))
  await db.delete(workspace).where(inArray(workspace.ownerId, userIds))
  await db.delete(project).where(inArray(project.ownerId, userIds))
  await db
    .delete(subscription)
    .where(inArray(subscription.referenceId, [...userIds, ...organizationIds]))
  if (organizationIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  await db.delete(userStats).where(inArray(userStats.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
})

interface Payer {
  userId: string
  subscriptionId: string
  /** The direct-v1 decision of a run admitted in the subscription's period. */
  decision: string
}

/** A user with the default $5 usage limit and no subscription. */
async function createUser(): Promise<string> {
  const userId = `update-cost-user-${generateId()}`
  userIds.push(userId)
  await db.insert(user).values({
    id: userId,
    name: 'Update Cost Test',
    email: `${userId}@update-cost.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(userStats).values({ id: generateId(), userId })
  return userId
}

/** A user on a pro subscription for `period`, whose close marker has caught up to it. */
async function createPayer(period: { start: Date; end: Date }): Promise<Payer> {
  const userId = await createUser()
  const subscriptionId = generateId()
  await db.insert(subscription).values({
    id: subscriptionId,
    plan: 'pro',
    referenceId: userId,
    status: 'active',
    periodStart: period.start,
    periodEnd: period.end,
    lastClosedPeriodStart: period.start,
  })
  const decision = serializeAccountBillingDecisionHeader({
    userId,
    billingEntity: { type: 'user', id: userId },
    billingPeriod: {
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      source: 'stripe',
    },
    payerSubscriptionId: subscriptionId,
  })
  return { userId, subscriptionId, decision }
}

function requestRows(requestKey: string) {
  return db
    .select({
      eventKey: usageLog.eventKey,
      cost: usageLog.cost,
      billingPeriodStart: usageLog.billingPeriodStart,
    })
    .from(usageLog)
    .where(inArray(usageLog.eventKey, [`update-cost:${requestKey}`, `update-cost:${requestKey}@1`]))
}

/** A free user's direct-v1 decision, admitted in the open default period as admission mints it. */
async function createFreePayer(): Promise<Payer> {
  const userId = await createUser()
  const decision = serializeAccountBillingDecisionHeader({
    userId,
    billingEntity: { type: 'user', id: userId },
    billingPeriod: {
      start: defaultBillingPeriod().start.toISOString(),
      end: defaultBillingPeriod().end.toISOString(),
      source: 'default',
    },
  })
  return { userId, subscriptionId: '', decision }
}

function callback(payer: Payer, requestKey: string, cost: number): NextRequest {
  return new NextRequest('http://localhost:3000/api/billing/update-cost', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': 'internal',
      'x-sim-billing-protocol': 'direct-v1',
      'x-sim-billing-request-id': requestKey,
      [BILLING_ACCOUNT_DECISION_HEADER]: payer.decision,
    },
    body: JSON.stringify({
      userId: payer.userId,
      cost,
      model: 'test-model',
      source: 'copilot',
      idempotencyKey: requestKey,
    }),
  })
}

/** A free user's personal workspace and the attribution its runs are admitted with. */
async function createFreeWorkspacePayer(): Promise<BillingAttributionSnapshot> {
  const userId = await createUser()
  const projectId = generateId()
  const workspaceId = generateId()
  await db.insert(project).values({ id: projectId, name: 'Update Cost Test', ownerId: userId })
  await db.insert(workspace).values({
    id: workspaceId,
    projectId,
    name: 'Update Cost Test',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  return {
    actorUserId: userId,
    workspaceId,
    organizationId: null,
    billedAccountUserId: userId,
    billingEntity: { type: 'user', id: userId },
    billingPeriod: {
      start: defaultBillingPeriod().start.toISOString(),
      end: defaultBillingPeriod().end.toISOString(),
      source: 'default',
    },
    payerSubscription: null,
  }
}

function attributedCallback(
  attribution: BillingAttributionSnapshot,
  requestKey: string,
  cost: number
): NextRequest {
  return new NextRequest('http://localhost:3000/api/billing/update-cost', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': 'internal',
      'x-sim-billing-protocol': 'attribution-v1',
      'x-sim-billing-request-id': requestKey,
      [BILLING_ATTRIBUTION_HEADER]: serializeBillingAttributionHeader(attribution),
    },
    body: JSON.stringify({
      userId: attribution.actorUserId,
      workspaceId: attribution.workspaceId,
      cost,
      model: 'test-model',
      source: 'copilot',
      idempotencyKey: requestKey,
    }),
  })
}

async function usageExceeded(response: ReturnType<typeof POST>): Promise<boolean> {
  const res = await response
  expect(res.status).toBe(200)
  return (await res.json()).usageExceeded
}

describe('direct-v1 cost callbacks in PostgreSQL', () => {
  it('records spend after a Stripe rollover in the payer current period', async () => {
    const now = Date.now()
    const admitted = { start: new Date(now - 10 * DAY_MS), end: new Date(now + 20 * DAY_MS) }
    const rolled = { start: new Date(now - 60 * 60 * 1000), end: new Date(now + 30 * DAY_MS) }
    const payer = await createPayer(admitted)
    const requestKey = generateId()

    expect((await POST(callback(payer, requestKey, 0.5), {})).status).toBe(200)
    await db
      .update(subscription)
      .set({ periodStart: rolled.start, periodEnd: rolled.end })
      .where(eq(subscription.id, payer.subscriptionId))
    expect((await POST(callback(payer, requestKey, 0.8), {})).status).toBe(200)

    const rows = await requestRows(requestKey)
    const byKey = new Map(rows.map((row) => [row.eventKey, row]))
    expect(rows).toHaveLength(2)
    expect(Number(byKey.get(`update-cost:${requestKey}`)?.cost)).toBeCloseTo(0.5)
    expect(byKey.get(`update-cost:${requestKey}`)?.billingPeriodStart?.getTime()).toBe(
      admitted.start.getTime()
    )
    expect(Number(byKey.get(`update-cost:${requestKey}@1`)?.cost)).toBeCloseTo(0.3)
    expect(byKey.get(`update-cost:${requestKey}@1`)?.billingPeriodStart?.getTime()).toBe(
      rolled.start.getTime()
    )
  })

  it("refuses spend that lands after the payer's terminal settlement", async () => {
    const now = Date.now()
    const period = { start: new Date(now - 10 * DAY_MS), end: new Date(now + 20 * DAY_MS) }
    const payer = await createPayer(period)
    const requestKey = generateId()

    expect((await POST(callback(payer, requestKey, 0.5), {})).status).toBe(200)
    await claimTerminalPeriod(payer.subscriptionId)
    const late = await POST(callback(payer, requestKey, 0.8), {})

    expect(late.status).toBe(409)
    expect(await late.json()).toMatchObject({ code: 'BILLING_PERIOD_ELAPSED', retryable: false })
    expect((await requestRows(requestKey)).map((row) => Number(row.cost))).toEqual([0.5])
  })

  it('refuses for reconciliation, not a retryable 500, a request past its period row limit', async () => {
    // SIM-1023: a trial switched monthly/yearly restarted its period on each switch, so one long
    // request filled all its period rows and every later callback failed with a retried 500.
    const now = Date.now()
    const end = new Date(now + 20 * DAY_MS)
    const payer = await createPayer({ start: new Date(now - 10 * DAY_MS), end })
    const requestKey = generateId()
    const rollTo = async (hoursAgo: number) =>
      db
        .update(subscription)
        .set({ periodStart: new Date(now - hoursAgo * 60 * 60 * 1000), periodEnd: end })
        .where(eq(subscription.id, payer.subscriptionId))

    expect((await POST(callback(payer, requestKey, 1), {})).status).toBe(200)
    for (let roll = 1; roll < 12; roll++) {
      await rollTo(24 - roll)
      expect((await POST(callback(payer, requestKey, 1 + roll), {})).status).toBe(200)
    }
    await rollTo(1)
    const refused = await POST(callback(payer, requestKey, 13), {})

    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'BILLING_PERIOD_ELAPSED', retryable: false })
    const rows = await db
      .select({ cost: usageLog.cost })
      .from(usageLog)
      .where(
        inArray(usageLog.eventKey, [
          `update-cost:${requestKey}`,
          ...Array.from({ length: 12 }, (_, index) => `update-cost:${requestKey}@${index + 1}`),
        ])
      )
    expect(rows).toHaveLength(12)
    expect(rows.reduce((sum, row) => sum + Number(row.cost), 0)).toBeCloseTo(12)
  })
})

/**
 * Each payer's first callback caches an admission ($1 of a $5 limit), and its second, inside the
 * near-limit cache window, records spend that takes it to $6.
 */
describe('usage standing after a charge that crosses the limit', () => {
  it('pauses a free direct-v1 run although its admission is cached', async () => {
    const payer = await createFreePayer()

    expect(await usageExceeded(POST(callback(payer, generateId(), 1), {}))).toBe(false)
    expect(await usageExceeded(POST(callback(payer, generateId(), 5), {}))).toBe(true)
  })

  it('pauses a free attributed run although its admission is cached', async () => {
    const attribution = await createFreeWorkspacePayer()

    expect(await usageExceeded(POST(attributedCallback(attribution, generateId(), 1), {}))).toBe(
      false
    )
    expect(await usageExceeded(POST(attributedCallback(attribution, generateId(), 5), {}))).toBe(
      true
    )
  })

  it("keeps serving a paid payer's cached admission", async () => {
    const now = Date.now()
    const payer = await createPayer({
      start: new Date(now - 10 * DAY_MS),
      end: new Date(now + 20 * DAY_MS),
    })

    expect(await usageExceeded(POST(callback(payer, generateId(), 1), {}))).toBe(false)
    expect(await usageExceeded(POST(callback(payer, generateId(), 5), {}))).toBe(false)
  })
})

describe('a run admitted under a reporting period whose contract moved to self-serve', () => {
  it("keeps recording its spend against the contract's current period", async () => {
    const now = Date.now()
    const userId = await createUser()
    const organizationId = `update-cost-org-${generateId()}`
    organizationIds.push(organizationId)
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Update Cost Org', slug: organizationId })
    await db
      .insert(member)
      .values({ id: generateId(), userId, organizationId, role: 'owner', createdAt: new Date() })
    const period = { start: new Date(now - 10 * DAY_MS), end: new Date(now + 20 * DAY_MS) }
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      stripeCustomerId: `cus_${generateId()}`,
      stripeSubscriptionId: `sub_${generateId()}`,
      periodStart: period.start,
      periodEnd: period.end,
      lastClosedPeriodStart: period.start,
      billingInterval: 'month',
      metadata: {
        plan: 'enterprise',
        referenceId: organizationId,
        seats: '5',
        invoiceAmountCents: '100000',
        usageLimitCredits: '200000',
        selfServe: 'true',
        seatPriceCents: '1000',
      },
    })
    const reportingStart = new Date(period.start)
    reportingStart.setUTCHours(0, 0, 0, 0)
    const decision = serializeAccountBillingDecisionHeader({
      userId,
      billingEntity: { type: 'organization', id: organizationId },
      billingPeriod: {
        start: reportingStart.toISOString(),
        end: new Date(reportingStart.getTime() + 30 * DAY_MS).toISOString(),
        source: 'reporting',
      },
    })
    const payer = { userId, subscriptionId: '', decision }
    const requestKey = generateId()

    expect((await POST(callback(payer, requestKey, 0.5), {})).status).toBe(200)
    await db
      .update(usageLog)
      .set({ billingPeriodStart: period.start, billingPeriodEnd: period.end })
      .where(eq(usageLog.eventKey, `update-cost:${requestKey}`))
    expect((await POST(callback(payer, requestKey, 0.8), {})).status).toBe(200)

    const rows = await requestRows(requestKey)
    expect(rows.map((row) => [Number(row.cost), row.billingPeriodStart?.getTime()])).toEqual([
      [0.8, period.start.getTime()],
    ])
  })
})
