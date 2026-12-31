/**
 * Turning on self-serve for an Enterprise contract with a reporting period, against real
 * PostgreSQL: the admin change, its Stripe sync, the webhook and the outbox all run for real, with
 * an in-memory Stripe.
 *
 * Failure modes covered:
 * - usage recorded under the reporting period stops counting toward the limit and overage;
 * - turning self-serve off and on again changes the counted usage;
 * - usage from before the Stripe period starts being counted, or another payer's rows move;
 * - more rows than one batch holds, all sharing one creation time, are left behind or loop forever;
 * - a run admitted before the change has its later charges refused, or recorded where nothing
 *   counts them, or recovered failures add up until the pass that counts them is dropped;
 * - a later pass pulls usage out of a period Stripe has since moved to;
 * - a contract already on Stripe's period is restated again by a later webhook;
 * - cancelling before the outbox runs leaves the recorded usage off the final invoice;
 * - a period that is already settled gains usage nothing will invoice.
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
import {
  createInMemoryStripe,
  type InMemoryStripe,
  stripeClientMock,
} from '@sim/testing/mocks/stripe.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import type Stripe from 'stripe'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/billing/stripe-client', () => stripeClientMock)

import { updateDashboardEnterpriseSelfServe } from '@/lib/admin/dashboard'
import { calculateSubscriptionOverage } from '@/lib/billing/core/billing'
import { resolveSubscriptionUsagePeriodOrDefault } from '@/lib/billing/core/reporting-period'
import { getBillingPeriodUsageCost, recordCumulativeUsage } from '@/lib/billing/core/usage-log'
import { ENTERPRISE_METADATA_SYNC_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import { USAGE_PERIOD_RESTATEMENT_EVENT_TYPE } from '@/lib/billing/usage-period-restatement-event'
import { handleManualEnterpriseSubscription } from '@/lib/billing/webhooks/enterprise'
import { handleSubscriptionDeleted } from '@/lib/billing/webhooks/subscription'
import { OUTBOX_HANDLER_GROUPS } from '@/lib/core/outbox/handlers'
import { processOutboxEvents } from '@/lib/core/outbox/service'

const DAY_MS = 86_400_000
const INCLUDED_DOLLARS = 1_000
const ACTOR = { id: null, name: 'Admin', email: 'admin@self-serve.test' }

let stripe: InMemoryStripe
const ownerIds: string[] = []
const organizationIds: string[] = []

beforeEach(async () => {
  await db.delete(outboxEvent)
  stripe = createInMemoryStripe()
  stripeClientMock.requireStripeClient.mockReturnValue(stripe.client)
})

afterAll(async () => {
  await db.delete(outboxEvent)
  await db.delete(usageLog).where(inArray(usageLog.userId, ownerIds))
  await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, ownerIds))
})

/** A contract ten days into its period, reporting from midnight UTC of the day it started. */
async function createReportingContract() {
  const organizationId = `org_${generateId()}`
  const ownerId = `user_${generateId()}`
  ownerIds.push(ownerId)
  organizationIds.push(organizationId)
  const stripeSubscriptionId = `sub_${generateId()}`
  const stripeCustomerId = `cus_${generateId()}`
  const reportingStart = new Date(Date.now() - 10 * DAY_MS)
  reportingStart.setUTCHours(0, 0, 0, 0)
  const periodStart = new Date(reportingStart.getTime() + 7 * 60 * 60 * 1000)
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Owner',
    email: `${ownerId}@self-serve.test`,
    emailVerified: true,
    stripeCustomerId,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: ownerId })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Org', slug: organizationId, createdAt: now })
  await db
    .insert(member)
    .values({ id: generateId(), userId: ownerId, organizationId, role: 'owner', createdAt: now })
  const metadata = {
    plan: 'enterprise',
    referenceId: organizationId,
    seats: '5',
    invoiceAmountCents: String(INCLUDED_DOLLARS * 100),
    usageLimitCredits: String(INCLUDED_DOLLARS * 200),
    reportingPeriodAnchorDate: reportingStart.toISOString().slice(0, 10),
    reportingPeriodInterval: 'month',
  }
  stripe.addSubscription({
    id: stripeSubscriptionId,
    customer: stripeCustomerId,
    unitAmount: INCLUDED_DOLLARS * 100,
    collectionMethod: 'send_invoice',
    currentPeriodStart: periodStart,
    metadata,
  })
  const item = stripe.subscription(stripeSubscriptionId).items.data[0]
  const subscriptionId = generateId()
  await db.insert(subscription).values({
    id: subscriptionId,
    plan: 'enterprise',
    referenceId: organizationId,
    stripeCustomerId,
    stripeSubscriptionId,
    status: 'active',
    periodStart: new Date(item.current_period_start * 1000),
    periodEnd: new Date(item.current_period_end * 1000),
    lastClosedPeriodStart: new Date(item.current_period_start * 1000),
    seats: 1,
    billingInterval: 'month',
    metadata,
  })
  return { organizationId, ownerId, subscriptionId, stripeSubscriptionId, reportingStart }
}

type Contract = Awaited<ReturnType<typeof createReportingContract>>

async function contractRow(contract: Contract) {
  const [row] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.id, contract.subscriptionId))
  return row
}

async function countedUsage(contract: Contract) {
  const period = resolveSubscriptionUsagePeriodOrDefault(await contractRow(contract))
  return getBillingPeriodUsageCost({ type: 'organization', id: contract.organizationId }, period)
}

/** Records `count` rows the way a run billed today stamps them: with the contract's usage period. */
async function recordRows(
  contract: Contract,
  cost: number,
  createdAt: Date,
  options: { count?: number; period?: { start: Date; end: Date } } = {}
) {
  const period =
    options.period ?? resolveSubscriptionUsagePeriodOrDefault(await contractRow(contract))
  await db.insert(usageLog).values(
    Array.from({ length: options.count ?? 1 }, () => ({
      id: generateId(),
      userId: contract.ownerId,
      category: 'model' as const,
      source: 'workflow' as const,
      description: 'usage',
      cost: String(cost),
      billingEntityType: 'organization' as const,
      billingEntityId: contract.organizationId,
      billingPeriodStart: period.start,
      billingPeriodEnd: period.end,
      createdAt,
    }))
  )
}

async function drainOutbox() {
  for (let pass = 0; pass < 10; pass++) {
    const result = await processOutboxEvents(OUTBOX_HANDLER_GROUPS)
    if (result.processed + result.retried === 0) return
  }
}

/** Stripe's redelivery of the contract's current state. */
async function deliverLatestWebhook() {
  await handleManualEnterpriseSubscription(stripe.events.at(-1) as Stripe.Event)
}

async function setSelfServe(contract: Contract, enabled: boolean) {
  await applySelfServe(contract, enabled)
  await drainOutbox()
}

/** The change as far as its webhook, before the outbox runs what the webhook queued. */
async function applySelfServe(contract: Contract, enabled: boolean) {
  await updateDashboardEnterpriseSelfServe(
    contract.organizationId,
    { enabled, seatPriceUsd: 10 },
    ACTOR
  )
  await drainOutbox()
  await deliverLatestWebhook()
  await db
    .update(outboxEvent)
    .set({ status: 'completed' })
    .where(eq(outboxEvent.eventType, ENTERPRISE_METADATA_SYNC_EVENT_TYPE))
}

/** Runs everything the outbox holds for later. */
async function elapseOutboxDelays() {
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(0) })
    .where(eq(outboxEvent.status, 'pending'))
  await drainOutbox()
}

function daysInto(contract: Contract, days: number) {
  return new Date(contract.reportingStart.getTime() + days * DAY_MS)
}

describe('turning on self-serve for a contract with a reporting period', () => {
  it('keeps the recorded usage counted toward the limit and overage, through off and on again', async () => {
    const contract = await createReportingContract()
    await recordRows(contract, 600, daysInto(contract, 2))
    await recordRows(contract, 650, daysInto(contract, 5))
    expect(await countedUsage(contract)).toBe(1_250)

    await setSelfServe(contract, true)

    expect(await countedUsage(contract)).toBe(1_250)
    const row = await contractRow(contract)
    expect(await calculateSubscriptionOverage({ ...row, sponsorship: null })).toBeCloseTo(250, 6)

    await setSelfServe(contract, false)
    expect(await countedUsage(contract)).toBe(1_250)
    await setSelfServe(contract, true)
    expect(await countedUsage(contract)).toBe(1_250)
  })

  it("counts only the contract's own usage from inside the Stripe period", async () => {
    const contract = await createReportingContract()
    const other = await createReportingContract()
    await recordRows(contract, 100, new Date(contract.reportingStart.getTime() - DAY_MS))
    await recordRows(contract, 40, daysInto(contract, 3))
    await recordRows(other, 7, daysInto(other, 3))

    await setSelfServe(contract, true)

    expect(await countedUsage(contract)).toBe(40)
    expect(await countedUsage(other)).toBe(7)
  })

  it('moves more rows than one batch holds when they share a creation time', async () => {
    const contract = await createReportingContract()
    for (let chunk = 0; chunk < 5; chunk++) {
      await recordRows(contract, 1, daysInto(contract, 4), { count: 1_000 })
    }

    await setSelfServe(contract, true)

    expect(await countedUsage(contract)).toBe(5_000)
  })

  it('counts what a run admitted before the change records after it', async () => {
    const contract = await createReportingContract()
    const admitted = resolveSubscriptionUsagePeriodOrDefault(await contractRow(contract))
    const charge = (eventKey: string, cost: number) =>
      recordCumulativeUsage({
        userId: contract.ownerId,
        billingEntity: { type: 'organization', id: contract.organizationId },
        billingPeriod: admitted,
        source: 'workspace-chat',
        model: 'test-model',
        cost,
        eventKey: `${eventKey}:${contract.organizationId}`,
      })
    await charge('running', 10)

    await setSelfServe(contract, true)
    await charge('running', 25)
    await charge('first-charge-after', 5)
    await elapseOutboxDelays()

    expect(await countedUsage(contract)).toBe(30)

    // One recovered failure short of a dead letter: a pass that succeeds starts the count again.
    await db
      .update(outboxEvent)
      .set({ attempts: 9 })
      .where(eq(outboxEvent.eventType, USAGE_PERIOD_RESTATEMENT_EVENT_TYPE))
    await charge('resumed-after-approval', 12)
    await elapseOutboxDelays()
    expect(await countedUsage(contract)).toBe(42)
    const [pass] = await db
      .select({ status: outboxEvent.status, attempts: outboxEvent.attempts })
      .from(outboxEvent)
      .where(eq(outboxEvent.eventType, USAGE_PERIOD_RESTATEMENT_EVENT_TYPE))
    expect(pass).toEqual({ status: 'pending', attempts: 0 })
  })

  it('leaves usage stamped with new bounds alone once Stripe moves the period', async () => {
    const contract = await createReportingContract()
    await setSelfServe(contract, true)
    const { periodEnd } = await contractRow(contract)
    if (!periodEnd) throw new Error('subscription period missing')
    await db
      .update(subscription)
      .set({
        periodStart: daysInto(contract, 9),
        periodEnd: new Date(periodEnd.getTime() + DAY_MS),
      })
      .where(eq(subscription.id, contract.subscriptionId))
    await recordRows(contract, 80, new Date())

    await elapseOutboxDelays()

    expect(await countedUsage(contract)).toBe(80)
  })

  it('leaves the ledger alone when a later webhook finds the contract already switched', async () => {
    const contract = await createReportingContract()
    await setSelfServe(contract, true)
    await elapseOutboxDelays()
    // A contract switched before usage was restated still holds rows under its old period.
    await recordRows(contract, 900, daysInto(contract, 3), {
      period: { start: contract.reportingStart, end: daysInto(contract, 31) },
    })

    stripe.updateOutsideSim(contract.stripeSubscriptionId, { metadata: { note: 'renewed' } })
    await deliverLatestWebhook()
    await elapseOutboxDelays()

    expect(await countedUsage(contract)).toBe(0)
  })

  it('invoices the recorded overage when the contract is cancelled before its usage is restated', async () => {
    const contract = await createReportingContract()
    await recordRows(contract, 1_250, daysInto(contract, 2))
    await applySelfServe(contract, true)
    const createInvoiceItem = vi.fn(async (_item: Stripe.InvoiceItemCreateParams) => ({}))
    stripeClientMock.requireStripeClient.mockReturnValue({
      ...stripe.client,
      invoices: {
        create: async () => ({ id: 'in_final' }),
        finalizeInvoice: async () => ({ id: 'in_final' }),
        sendInvoice: async () => ({ id: 'in_final' }),
      },
      invoiceItems: { create: createInvoiceItem },
    })

    await handleSubscriptionDeleted(await contractRow(contract), `evt_${generateId()}`)

    expect(createInvoiceItem).toHaveBeenCalledTimes(1)
    expect(createInvoiceItem.mock.calls[0][0]).toMatchObject({ amount: 25_000 })
  })

  it('moves nothing into a period that has already been settled', async () => {
    const contract = await createReportingContract()
    await recordRows(contract, 50, daysInto(contract, 3))
    const { periodEnd } = await contractRow(contract)
    await db
      .update(subscription)
      .set({ lastClosedPeriodStart: periodEnd })
      .where(eq(subscription.id, contract.subscriptionId))

    await setSelfServe(contract, true)

    const rows = await db
      .select({ start: usageLog.billingPeriodStart })
      .from(usageLog)
      .where(eq(usageLog.billingEntityId, contract.organizationId))
    expect(rows).toEqual([{ start: contract.reportingStart }])
  })
})
