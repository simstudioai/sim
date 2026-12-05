import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
  sponsorshipPaidContinuation as continuation,
  idempotencyKey,
  member,
  organization,
  outboxEvent,
  subscription,
  teamSponsorship,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import Stripe from 'stripe'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ensureUserInOrganizationTx,
  removeUserFromOrganization,
} from '@/lib/billing/organizations/membership'
import {
  cancelPaidContinuation,
  consentPaidContinuation,
  quotePaidContinuation,
  requestSponsorshipExtension,
  setupPaidContinuation,
} from '@/lib/billing/paid-continuation/application'
import { paidContinuationOutboxHandlers } from '@/lib/billing/paid-continuation/outbox'
import {
  assertNoPaidContinuationIntent,
  getPaidContinuationContext,
  getPaidContinuationSeatCap,
} from '@/lib/billing/paid-continuation/records'
import { extendSponsorship } from '@/lib/billing/sponsorships/application'
import { getEffectiveOrganizationAccess } from '@/lib/billing/sponsorships/records'
import { processOutboxEventById } from '@/lib/core/outbox/service'

const { client } = vi.hoisted(() => {
  process.env.STRIPE_PRICE_TEAM_25_MO = 'price_team'
  process.env.BILLING_ENABLED = 'true'
  return { client: { current: null as Stripe | null } }
})
vi.mock('@/lib/billing/stripe-client', () => ({ requireStripeClient: () => client.current }))
const ids: string[] = []
const events: string[] = []
const operations: string[] = []
const invitees: string[] = []
async function invitee() {
  const id = generateId()
  invitees.push(id)
  await db.insert(user).values({
    id,
    email: `${id}@example.test`,
    name: 'Invitee',
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return id
}
let stripe: Stripe
beforeEach(() => {
  stripe = new Stripe('sk_test_synthetic', { apiVersion: '2025-08-27.basil' })
  client.current = stripe
  vi.mocked(vi.spyOn(stripe.prices, 'retrieve'), { partial: true, deep: true }).mockResolvedValue({
    id: 'price_team',
    active: true,
    type: 'recurring',
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    billing_scheme: 'per_unit',
    unit_amount: 2500,
    currency: 'usd',
  })
})
async function fixture() {
  const id = generateId()
  ids.push(id)
  await db.insert(user).values({
    id: `${id}-user`,
    name: 'Paid fixture',
    email: `${id}@example.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db
    .insert(organization)
    .values({ id, name: 'Paid fixture', slug: id, createdAt: new Date() })
  await db.insert(member).values({ id, organizationId: id, userId: `${id}-user`, role: 'owner' })
  await db.insert(subscription).values({
    id: `personal:${id}`,
    referenceId: `${id}-user`,
    plan: 'pro_6000',
    status: 'active',
    stripeSubscriptionId: `personal_${id}`,
    cancelAtPeriodEnd: false,
  })
  await db.insert(teamSponsorship).values({
    id,
    issuanceKey: id,
    issuanceFingerprint: id,
    recipientEmail: `${id}@example.test`,
    tier: 'team_6000',
    durationSeconds: 86400,
    seatCap: 4,
    status: 'active',
    organizationId: id,
    claimantUserId: `${id}-user`,
    claimedOrganizationId: id,
    claimedUserId: `${id}-user`,
    claimedWorkspaceId: id,
    setupFingerprint: id,
    startsAt: new Date(Date.now() - 60000),
    endsAt: new Date(Date.now() + 86400000),
    issuer: {},
    reason: 'Test',
  })
  const principal: SessionPrincipal = { kind: 'session', userId: `${id}-user`, sessionId: id }
  return { id, principal }
}
async function quote(f: Awaited<ReturnType<typeof fixture>>) {
  return quotePaidContinuation.execute({
    principal: f.principal,
    input: { sponsorshipId: f.id, plan: 'team_6000', seats: 2 },
  })
}
function operationId() {
  const id = generateId()
  operations.push(id)
  return id
}
async function ready(f: Awaited<ReturnType<typeof fixture>>) {
  const quoted = await quote(f)
  const md = { simPaidContinuationId: quoted.id, simOrganizationId: f.id }
  vi.mocked(vi.spyOn(stripe.customers, 'create'), { partial: true, deep: true }).mockResolvedValue({
    id: `cus_${f.id}`,
    metadata: md,
  })
  vi.mocked(vi.spyOn(stripe.customers, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `cus_${f.id}`,
    metadata: md,
  })
  vi.mocked(vi.spyOn(stripe.setupIntents, 'create'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `seti_${f.id}`,
  })
  const pending = await setupPaidContinuation.execute({
    principal: f.principal,
    input: { sponsorshipId: f.id, expectedRevision: quoted.revision, operationId: operationId() },
  })
  events.push(pending.pendingOperationId!)
  expect(
    await processOutboxEventById(pending.pendingOperationId!, paidContinuationOutboxHandlers)
  ).toBe('completed')
  const [row] = await db.select().from(continuation).where(eq(continuation.id, quoted.id))
  const { customerId, setupIntentId } = row
  if (!customerId || !setupIntentId) throw new Error('Setup did not persist its provider receipts')
  vi.mocked(vi.spyOn(stripe.setupIntents, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: setupIntentId,
    customer: customerId,
    metadata: md,
    status: 'succeeded',
    usage: 'off_session',
    payment_method: `pm_${f.id}`,
  })
  vi.mocked(vi.spyOn(stripe.paymentMethods, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `pm_${f.id}`,
    customer: customerId,
  })
  return { ...row, customerId, setupIntentId }
}
afterAll(async () => {
  if (events.length) await db.delete(outboxEvent).where(inArray(outboxEvent.id, events))
  if (ids.length) {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, ids))
    await db.delete(continuation).where(inArray(continuation.sponsorshipId, ids))
    await db.delete(teamSponsorship).where(inArray(teamSponsorship.id, ids))
    await db.delete(subscription).where(
      inArray(
        subscription.id,
        ids.map((id) => `personal:${id}`)
      )
    )
    await db.delete(organization).where(inArray(organization.id, ids))
    await db.delete(user).where(
      inArray(
        user.id,
        ids.map((id) => `${id}-user`)
      )
    )
  }
  if (invitees.length) {
    await db.delete(subscription).where(inArray(subscription.referenceId, invitees))
    await db.delete(user).where(inArray(user.id, invitees))
  }
  if (operations.length)
    await db.delete(idempotencyKey).where(
      inArray(
        idempotencyKey.key,
        operations.flatMap((id) =>
          ['setup', 'start', 'cancel', 'extend'].map((a) => `sponsorship-paid:${a}:${id}`)
        )
      )
    )
})

describe('sponsored paid owner consent and durable intent', () => {
  it('refuses non-owner, under-seated and unconfigured-price consent paths', async () => {
    const f = await fixture()
    const other = await fixture()
    await expect(
      quotePaidContinuation.execute({
        principal: other.principal,
        input: { sponsorshipId: f.id, plan: 'team_6000', seats: 2 },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      quotePaidContinuation.execute({
        principal: f.principal,
        input: { sponsorshipId: f.id, plan: 'pro_6000', seats: 2 },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await getPaidContinuationContext(f.id)).toEqual({ kind: 'unmanaged' })
  })
  it('saves a method without charging and serializes competing consent operations', async () => {
    const f = await fixture()
    const row = await ready(f)
    const create = vi.spyOn(stripe.subscriptions, 'create')
    const input = {
      sponsorshipId: f.id,
      expectedRevision: row.revision,
      operationId: operationId(),
      consent: true as const,
    }
    const result = await consentPaidContinuation.execute({ principal: f.principal, input })
    events.push(result.pendingOperationId!)
    expect(await consentPaidContinuation.execute({ principal: f.principal, input })).toEqual(result)
    await expect(
      consentPaidContinuation.execute({
        principal: f.principal,
        input: { ...input, operationId: operationId() },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(create).not.toHaveBeenCalled()
    await expect(assertNoPaidContinuationIntent(db, f.id)).rejects.toThrow('Reconcile')
    expect(await getPaidContinuationSeatCap(f.id)).toBe(2)
    expect(await getPaidContinuationContext(f.id)).toEqual({ kind: 'pending' })
    await expect(
      extendSponsorship.execute({
        principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
        input: {
          sponsorshipId: f.id,
          expectedRevision: 1,
          operationId: operationId(),
          endsAt: new Date(Date.now() + 172800000).toISOString(),
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    const [personal] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.id, `personal:${f.id}`))
    expect(personal.cancelAtPeriodEnd).toBe(false)
    expect(personal.stripeSubscriptionId).toBe(`personal_${f.id}`)
  })
  it('serializes the last consented seat while a paid start is pending', async () => {
    const f = await fixture()
    const row = await ready(f)
    const pending = await consentPaidContinuation.execute({
      principal: f.principal,
      input: {
        sponsorshipId: f.id,
        expectedRevision: row.revision,
        operationId: operationId(),
        consent: true,
      },
    })
    events.push(pending.pendingOperationId!)
    const people = await Promise.all([invitee(), invitee()])
    const joined = await Promise.all(
      people.map((userId) =>
        db.transaction((tx) =>
          ensureUserInOrganizationTx(tx, { userId, organizationId: f.id, role: 'member' })
        )
      )
    )
    expect(joined.filter((result) => result.success)).toHaveLength(1)
    expect(joined.filter((result) => result.failureCode === 'no-seats-available')).toHaveLength(1)
  })
  it('refuses stale sponsorship consent and only commits extension after outbox completion', async () => {
    const f = await fixture()
    const row = await ready(f)
    const nextEnd = new Date(Date.now() + 172800000).toISOString()
    const extensionInput = {
      sponsorshipId: f.id,
      expectedRevision: 1,
      expectedPaidContinuationRevision: row.revision,
      operationId: operationId(),
      endsAt: nextEnd,
    }
    const pending = await extendSponsorship.execute({
      principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
      input: extensionInput,
    })
    expect(pending.status).toBe('pending')
    expect(
      await extendSponsorship.execute({
        principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
        input: extensionInput,
      })
    ).toEqual(pending)
    events.push(pending.pendingOperationId!)
    const [before] = await db.select().from(teamSponsorship).where(eq(teamSponsorship.id, f.id))
    expect(before.endsAt!.toISOString()).not.toBe(nextEnd)
    expect(
      await processOutboxEventById(pending.pendingOperationId!, paidContinuationOutboxHandlers)
    ).toBe('completed')
    const [after] = await db.select().from(teamSponsorship).where(eq(teamSponsorship.id, f.id))
    expect(after.endsAt!.toISOString()).toBe(nextEnd)
    expect(after.startsAt).toEqual(before.startsAt)
    expect(
      await extendSponsorship.execute({
        principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
        input: extensionInput,
      })
    ).toEqual(pending)
    await expect(
      consentPaidContinuation.execute({
        principal: f.principal,
        input: {
          sponsorshipId: f.id,
          expectedRevision: row.revision,
          operationId: operationId(),
          consent: true,
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })
})

it('commits exact paid activation once and never grants access on active provider status alone', async () => {
  const f = await fixture()
  const row = await ready(f)
  const md = { simPaidContinuationId: row.id, simOrganizationId: f.id }
  const now = Math.floor(Date.now() / 1000)
  const providerSubscription = {
    id: `sub_${f.id}`,
    customer: row.customerId,
    metadata: md,
    status: 'active' as const,
    discounts: [],
    trial_start: null,
    pause_collection: null,
    collection_method: 'charge_automatically' as const,
    latest_invoice: `in_${f.id}`,
    items: {
      data: [
        {
          id: `si_${f.id}`,
          price: { id: row.priceId, unit_amount: 2500, currency: 'usd' },
          quantity: 2,
          current_period_start: now,
          current_period_end: now + 86400,
        },
      ],
    },
  }
  const invoice = {
    id: `in_${f.id}`,
    customer: row.customerId,
    parent: { subscription_details: { subscription: providerSubscription.id } },
    status: 'open' as Stripe.Invoice.Status,
    amount_paid: 0,
    amount_remaining: 5000,
    total: 5000,
    currency: 'usd',
    starting_balance: 0,
    ending_balance: 0,
    payments: {
      data: [
        {
          payment: {
            payment_intent: {
              id: `pi_${f.id}`,
              status: 'requires_action' as Stripe.PaymentIntent.Status,
              currency: 'usd',
              amount_received: 0,
              customer: row.customerId,
            },
          },
        },
      ],
      has_more: false,
    },
  }
  vi.mocked(vi.spyOn(stripe.subscriptionSchedules, 'create'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `sched_${f.id}`,
    customer: row.customerId,
    metadata: md,
    subscription: providerSubscription.id,
  })
  vi.mocked(vi.spyOn(stripe.subscriptionSchedules, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `sched_${f.id}`,
    customer: row.customerId,
    metadata: md,
    subscription: providerSubscription.id,
    status: 'active',
  })
  vi.mocked(vi.spyOn(stripe.subscriptions, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue(providerSubscription)
  vi.mocked(vi.spyOn(stripe.invoices, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockImplementation(async () => invoice)
  const pending = await consentPaidContinuation.execute({
    principal: f.principal,
    input: {
      sponsorshipId: f.id,
      expectedRevision: row.revision,
      operationId: operationId(),
      consent: true,
    },
  })
  events.push(pending.pendingOperationId!)
  expect(
    await processOutboxEventById(pending.pendingOperationId!, paidContinuationOutboxHandlers)
  ).toBe('completed')
  expect(await getPaidContinuationContext(f.id)).toEqual({ kind: 'pending' })
  await db
    .update(teamSponsorship)
    .set({ endsAt: new Date(Date.now() - 1000) })
    .where(eq(teamSponsorship.id, f.id))
  expect(await getEffectiveOrganizationAccess(f.id)).toMatchObject({ kind: 'unavailable' })
  invoice.status = 'paid'
  invoice.amount_paid = 5000
  invoice.amount_remaining = 0
  const payment = invoice.payments.data[0].payment.payment_intent
  payment.status = 'succeeded'
  payment.amount_received = 5000
  const { handlePaidContinuationEvent } = await import('@/lib/billing/paid-continuation/webhooks')
  const eventPayload = JSON.stringify({
    id: `evt_${f.id}`,
    object: 'event',
    api_version: '2025-08-27.basil',
    created: now,
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'customer.subscription.updated',
    data: { object: providerSubscription },
  })
  const webhookSecret = 'whsec_paid_continuation_fixture'
  const event = stripe.webhooks.constructEvent(
    eventPayload,
    stripe.webhooks.generateTestHeaderString({ payload: eventPayload, secret: webhookSecret }),
    webhookSecret
  )
  await handlePaidContinuationEvent(event)
  await handlePaidContinuationEvent(event)
  const eventId = `sponsored-paid-webhook:${event.id}`
  events.push(eventId)
  expect(await processOutboxEventById(eventId, paidContinuationOutboxHandlers)).toBe('completed')
  expect(await getPaidContinuationContext(f.id)).toMatchObject({
    kind: 'paid',
    invoiceId: invoice.id,
    subscription: { referenceId: f.id, seats: 2, status: 'active' },
  })
  expect(await getEffectiveOrganizationAccess(f.id)).toMatchObject({
    kind: 'paid',
    subscription: { referenceId: f.id, seats: 2 },
  })
  const joiningUserId = await invitee()
  const personalPlanId = generateId()
  await db.insert(subscription).values({
    id: personalPlanId,
    stripeSubscriptionId: `sub_personal_${joiningUserId}`,
    referenceId: joiningUserId,
    plan: 'pro_6000',
    status: 'active',
    billingInterval: 'year',
    cancelAtPeriodEnd: false,
  })
  expect(
    await db.transaction((tx) =>
      ensureUserInOrganizationTx(tx, {
        userId: joiningUserId,
        organizationId: f.id,
        role: 'member',
      })
    )
  ).toMatchObject({ success: true })
  expect(
    (await db.select().from(subscription).where(eq(subscription.id, personalPlanId)))[0]
      .cancelAtPeriodEnd
  ).toBe(false)
  await db
    .update(subscription)
    .set({ cancelAtPeriodEnd: true })
    .where(eq(subscription.id, personalPlanId))
  const [joinedMember] = await db.select().from(member).where(eq(member.userId, joiningUserId))
  expect(
    await removeUserFromOrganization({
      userId: joiningUserId,
      organizationId: f.id,
      memberId: joinedMember.id,
      actorUserId: f.principal.userId,
    })
  ).toMatchObject({ success: true })
  expect(
    (await db.select().from(subscription).where(eq(subscription.id, personalPlanId)))[0]
      .cancelAtPeriodEnd
  ).toBe(true)
  providerSubscription.items.data[0].quantity = 3
  const renewalEvent = { ...event, id: `${event.id}_renewal` }
  await handlePaidContinuationEvent(renewalEvent)
  const renewalEventId = `sponsored-paid-webhook:${renewalEvent.id}`
  events.push(renewalEventId)
  expect(await processOutboxEventById(renewalEventId, paidContinuationOutboxHandlers)).toBe(
    'completed'
  )
  expect(await getPaidContinuationContext(f.id)).toMatchObject({
    kind: 'paid',
    subscription: { seats: 3 },
  })
  invoice.status = 'open'
  invoice.amount_remaining = 7500
  payment.status = 'requires_payment_method'
  const failedRenewal = { ...event, id: `${event.id}_failed` }
  await handlePaidContinuationEvent(failedRenewal)
  const failedRenewalId = `sponsored-paid-webhook:${failedRenewal.id}`
  events.push(failedRenewalId)
  expect(await processOutboxEventById(failedRenewalId, paidContinuationOutboxHandlers)).toBe(
    'completed'
  )
  expect(await getPaidContinuationContext(f.id)).toEqual({ kind: 'pending' })
  const [current] = await db.select().from(continuation).where(eq(continuation.id, row.id))
  await expect(
    cancelPaidContinuation.execute({
      principal: f.principal,
      input: {
        sponsorshipId: f.id,
        expectedRevision: current.revision,
        operationId: operationId(),
      },
    })
  ).rejects.toMatchObject({ code: 'conflict' })
  await db.delete(subscription).where(eq(subscription.id, `sponsored-paid:${row.id}`))
})

it('resumes setup from a checkpointed customer after a provider response failure', async () => {
  const f = await fixture()
  const quoted = await quote(f)
  const md = { simPaidContinuationId: quoted.id, simOrganizationId: f.id }
  const createCustomer = vi
    .mocked(vi.spyOn(stripe.customers, 'create'), { partial: true, deep: true })
    .mockResolvedValue({ id: `cus_${f.id}`, metadata: md })
  vi.mocked(vi.spyOn(stripe.customers, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `cus_${f.id}`,
    metadata: md,
  })
  vi.mocked(vi.spyOn(stripe.setupIntents, 'create'), { partial: true, deep: true })
    .mockRejectedValueOnce(new Error('Provider response unavailable'))
    .mockResolvedValue({ id: `seti_${f.id}` })
  const pending = await setupPaidContinuation.execute({
    principal: f.principal,
    input: { sponsorshipId: f.id, expectedRevision: quoted.revision, operationId: operationId() },
  })
  events.push(pending.pendingOperationId!)
  expect(
    await processOutboxEventById(pending.pendingOperationId!, paidContinuationOutboxHandlers)
  ).toBe('pending')
  const [failed] = await db
    .select()
    .from(outboxEvent)
    .where(eq(outboxEvent.id, pending.pendingOperationId!))
  expect(failed.payload).toMatchObject({ customerId: `cus_${f.id}` })
  expect(
    (await db.select().from(continuation).where(eq(continuation.id, quoted.id)))[0]
      .pendingOperationId
  ).toBe(pending.pendingOperationId)
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(0) })
    .where(eq(outboxEvent.id, pending.pendingOperationId!))
  expect(
    await processOutboxEventById(pending.pendingOperationId!, paidContinuationOutboxHandlers)
  ).toBe('completed')
  expect(createCustomer).toHaveBeenCalledTimes(1)
  expect(
    (await db.select().from(continuation).where(eq(continuation.id, quoted.id)))[0]
  ).toMatchObject({
    customerId: `cus_${f.id}`,
    setupIntentId: `seti_${f.id}`,
    pendingOperationId: null,
  })
})

it('refuses an extension at a processing invoice boundary without changing sponsorship dates', async () => {
  const f = await fixture()
  const row = await ready(f)
  const md = { simPaidContinuationId: row.id, simOrganizationId: f.id }
  await db
    .update(continuation)
    .set({
      state: 'scheduled',
      consentedAt: new Date(),
      consentedBy: f.principal.userId,
      paymentMethodId: `pm_${f.id}`,
      scheduleId: `sched_${f.id}`,
    })
    .where(eq(continuation.id, row.id))
  const now = Math.floor(Date.now() / 1000)
  const sub = {
    id: `sub_${f.id}`,
    customer: row.customerId,
    metadata: md,
    status: 'active' as const,
    discounts: [],
    trial_start: null,
    pause_collection: null,
    collection_method: 'charge_automatically' as const,
    latest_invoice: `in_${f.id}`,
    items: {
      data: [
        {
          price: { id: row.priceId, unit_amount: 2500, currency: 'usd' },
          quantity: 2,
          current_period_start: now,
          current_period_end: now + 86400,
        },
      ],
    },
  }
  vi.mocked(vi.spyOn(stripe.subscriptionSchedules, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue({
    id: `sched_${f.id}`,
    customer: row.customerId,
    metadata: md,
    status: 'active',
    subscription: sub.id,
  })
  vi.mocked(vi.spyOn(stripe.subscriptions, 'retrieve'), {
    partial: true,
    deep: true,
  }).mockResolvedValue(sub)
  vi.mocked(vi.spyOn(stripe.invoices, 'retrieve'), { partial: true, deep: true }).mockResolvedValue(
    {
      id: `in_${f.id}`,
      customer: row.customerId,
      parent: { subscription_details: { subscription: sub.id } },
      status: 'open' as Stripe.Invoice.Status,
      total: 5000,
      amount_paid: 0,
      currency: 'usd',
      starting_balance: 0,
      ending_balance: 0,
      payments: {
        data: [{ payment: { payment_intent: { status: 'processing' } } }],
        has_more: false,
      },
    }
  )
  const cancel = vi.spyOn(stripe.subscriptionSchedules, 'cancel')
  const [before] = await db.select().from(teamSponsorship).where(eq(teamSponsorship.id, f.id))
  const pending = await requestSponsorshipExtension.execute({
    principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
    input: {
      sponsorshipId: f.id,
      expectedRevision: row.revision,
      expectedSponsorshipRevision: 1,
      endsAt: new Date(Date.now() + 172800000).toISOString(),
      operationId: operationId(),
    },
  })
  events.push(pending.pendingOperationId!)
  expect(
    await processOutboxEventById(pending.pendingOperationId!, paidContinuationOutboxHandlers)
  ).toBe('completed')
  expect(cancel).not.toHaveBeenCalled()
  const [after] = await db.select().from(teamSponsorship).where(eq(teamSponsorship.id, f.id))
  expect(after.endsAt).toEqual(before.endsAt)
  expect(after.revision).toBe(before.revision)
  const [event] = await db
    .select()
    .from(outboxEvent)
    .where(eq(outboxEvent.id, pending.pendingOperationId!))
  expect(event.payload).toMatchObject({
    refusal: 'Payment is paid or processing; automatic postponement refused',
    oldStripeSubscriptionId: sub.id,
  })
  expect(await getPaidContinuationContext(f.id)).toEqual({ kind: 'pending' })
  await db.delete(subscription).where(eq(subscription.id, `sponsored-paid:${row.id}`))
})
