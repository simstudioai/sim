/**
 * Payment failure and recovery against real PostgreSQL: a failed invoice blocks its payer, and a
 * paid invoice lifts the payment-failed block from every member its failure blocked, whoever the
 * organization's owner is by then. A paid credit purchase adds its credit exactly once, however
 * Stripe redelivers it.
 */
import { db } from '@sim/db'
import {
  creditPurchaseGrant,
  idempotencyKey,
  member,
  organization,
  subscription,
  user,
  userStats,
} from '@sim/db/schema'
import { createMockStripeEvent } from '@sim/testing/mocks/stripe.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray, like } from 'drizzle-orm'
import type Stripe from 'stripe'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { addPrepaidCredit } from '@/lib/billing/credits/purchase'
import {
  handleInvoicePaymentFailed,
  handleInvoicePaymentSucceeded,
} from '@/lib/billing/webhooks/invoices'

const { stripeStub } = vi.hoisted(() => ({
  stripeStub: {
    invoices: { list: vi.fn(), retrieve: vi.fn() },
    invoicePayments: { list: vi.fn() },
    subscriptions: { retrieve: vi.fn() },
  },
}))

vi.mock('@/lib/billing/stripe-client', () => ({
  requireStripeClient: () => stripeStub,
  getStripeClient: () => stripeStub,
}))

vi.mock('@/lib/messaging/email/mailer', () => ({ sendEmail: vi.fn() }))

const userIds: string[] = []
const organizationIds: string[] = []
const personalPayerIds: string[] = []

async function createUser(blocked: boolean): Promise<string> {
  const id = `invoice-recovery-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Invoice Recovery Test',
    email: `${id}@invoice-recovery.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({
    id: generateId(),
    userId: id,
    billingBlocked: blocked,
    billingBlockedReason: blocked ? 'payment_failed' : null,
  })
  userIds.push(id)
  return id
}

/** A Team organization whose owner is `ownerBlocked` and whose other members are `membersBlocked`. */
async function createTeam(ownerBlocked: boolean, membersBlocked: boolean) {
  const organizationId = `invoice-recovery-org-${generateId()}`
  await db.insert(organization).values({
    id: organizationId,
    name: 'Invoice Recovery Org',
    slug: organizationId,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  organizationIds.push(organizationId)
  const ownerId = await createUser(ownerBlocked)
  const memberIds = [await createUser(membersBlocked), await createUser(membersBlocked)]
  for (const [index, userId] of [ownerId, ...memberIds].entries()) {
    await db.insert(member).values({
      id: generateId(),
      userId,
      organizationId,
      role: index === 0 ? 'owner' : 'member',
      createdAt: new Date(),
    })
  }
  const stripeSubscriptionId = `sub_${generateId()}`
  const stripeCustomerId = `cus_${generateId()}`
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'team_6000',
    referenceId: organizationId,
    stripeCustomerId,
    stripeSubscriptionId,
    status: 'active',
    seats: 3,
    periodStart: new Date(Date.now() - 86_400_000),
    periodEnd: new Date(Date.now() + 29 * 86_400_000),
  })
  return { organizationId, ownerId, memberIds, stripeSubscriptionId, stripeCustomerId }
}

function paidOverageInvoice(team: {
  stripeSubscriptionId: string
  stripeCustomerId: string
}): Stripe.Event {
  return createMockStripeEvent(
    'invoice.payment_succeeded',
    {
      id: `in_${generateId()}`,
      object: 'invoice',
      amount_paid: 3582,
      billing_reason: 'manual',
      customer: team.stripeCustomerId,
      currency: 'usd',
      metadata: {
        billingPeriod: '2026-10',
        subscriptionId: team.stripeSubscriptionId,
        type: 'overage_threshold_billing_org',
      },
    },
    { id: `evt_${generateId()}` }
  )
}

/** The plan's renewal, still open after Stripe charged it, with its payment in `paymentStatus`. */
function stubOpenRenewal(
  team: { stripeSubscriptionId: string },
  paymentStatus: Stripe.PaymentIntent.Status
) {
  const renewalId = `in_${generateId()}`
  stripeStub.invoices.list.mockImplementation(async function* () {
    yield {
      id: renewalId,
      collection_method: 'charge_automatically',
      attempted: true,
      attempt_count: 0,
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: team.stripeSubscriptionId },
      },
    }
  })
  stripeStub.invoicePayments.list.mockImplementation(
    async ({ invoice, expand }: Stripe.InvoicePaymentListParams) => {
      const intent = { id: 'pi_renewal', status: paymentStatus }
      const isExpanded = expand?.includes('data.payment.payment_intent')
      const payment = { payment_intent: isExpanded ? intent : intent.id }
      return { data: invoice === renewalId ? [{ payment }] : [] }
    }
  )
}

async function blockedUserIds(ids: string[]): Promise<string[]> {
  const rows = await db
    .select({ userId: userStats.userId, billingBlocked: userStats.billingBlocked })
    .from(userStats)
    .where(inArray(userStats.userId, ids))
  return rows.filter((row) => row.billingBlocked).map((row) => row.userId)
}

beforeEach(() => {
  stripeStub.invoices.list.mockReset()
  stripeStub.invoices.list.mockImplementation(async function* () {})
  stripeStub.invoicePayments.list.mockReset()
  stripeStub.invoicePayments.list.mockResolvedValue({ data: [] })
  stripeStub.invoices.retrieve.mockReset()
  stripeStub.invoices.retrieve.mockImplementation(async () => ({
    status: 'open',
    attempt_count: 0,
  }))
  stripeStub.subscriptions.retrieve.mockReset()
  stripeStub.subscriptions.retrieve.mockResolvedValue({ status: 'past_due' })
})

afterAll(async () => {
  if (personalPayerIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, personalPayerIds))
  }
  if (organizationIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
    await db.delete(member).where(inArray(member.organizationId, organizationIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  if (userIds.length > 0) {
    await db.delete(creditPurchaseGrant).where(inArray(creditPurchaseGrant.entityId, userIds))
    await db.delete(userStats).where(inArray(userStats.userId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
})

describe('a paid invoice after a failed one', () => {
  it('unblocks members still blocked when the owner was already unblocked', async () => {
    // The owner's row was cleared by another organization's recovery, or ownership moved to a
    // member who joined after the block.
    const team = await createTeam(false, true)

    await handleInvoicePaymentSucceeded(paidOverageInvoice(team))

    expect(await blockedUserIds([team.ownerId, ...team.memberIds])).toEqual([])
  })

  it('keeps members blocked while another invoice for the plan is still failing', async () => {
    const team = await createTeam(true, true)
    stripeStub.invoices.list.mockImplementation(async function* () {
      yield {
        id: `in_${generateId()}`,
        collection_method: 'charge_automatically',
        attempt_count: 1,
        metadata: {
          subscriptionId: team.stripeSubscriptionId,
          type: 'overage_threshold_billing_org',
        },
      }
    })

    await handleInvoicePaymentSucceeded(paidOverageInvoice(team))

    expect(stripeStub.invoices.list).toHaveBeenCalledWith(
      expect.objectContaining({ customer: team.stripeCustomerId, status: 'open' })
    )
    expect((await blockedUserIds([team.ownerId, ...team.memberIds])).sort()).toEqual(
      [team.ownerId, ...team.memberIds].sort()
    )
  })

  it("unblocks members while the plan's renewal payment is still processing", async () => {
    const team = await createTeam(true, true)
    stubOpenRenewal(team, 'processing')

    await handleInvoicePaymentSucceeded(paidOverageInvoice(team))

    expect(await blockedUserIds([team.ownerId, ...team.memberIds])).toEqual([])
  })

  it("keeps members blocked while the plan's renewal payment has failed", async () => {
    const team = await createTeam(true, true)
    stubOpenRenewal(team, 'requires_payment_method')

    await handleInvoicePaymentSucceeded(paidOverageInvoice(team))

    expect(await blockedUserIds([team.ownerId, ...team.memberIds])).toHaveLength(3)
  })

  it('skips the Stripe invoice listing for an organization nobody is blocked in', async () => {
    const team = await createTeam(false, false)

    await handleInvoicePaymentSucceeded(paidOverageInvoice(team))

    expect(stripeStub.invoices.list).not.toHaveBeenCalled()
  })
})

/** A failed charge on `payer`'s plan, as Stripe reports it in `invoice.payment_failed`. */
function failedInvoiceEvent(
  payer: { stripeSubscriptionId: string; stripeCustomerId: string },
  attemptCount: number
): Stripe.Event {
  return createMockStripeEvent(
    'invoice.payment_failed',
    {
      id: `in_${generateId()}`,
      object: 'invoice',
      amount_due: 25500,
      attempt_count: attemptCount,
      billing_reason: 'subscription_update',
      customer: payer.stripeCustomerId,
      currency: 'usd',
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: payer.stripeSubscriptionId },
      },
    },
    { id: `evt_${generateId()}` }
  )
}

describe('a failed invoice', () => {
  /** A personal Pro plan whose first charge Stripe just failed, as when an ineligible trial ends. */
  async function createPastDuePro() {
    const userId = await createUser(false)
    const stripeSubscriptionId = `sub_${generateId()}`
    const stripeCustomerId = `cus_${generateId()}`
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'pro_6000',
      referenceId: userId,
      stripeCustomerId,
      stripeSubscriptionId,
      status: 'past_due',
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + 365 * 86_400_000),
    })
    personalPayerIds.push(userId)
    return { userId, stripeSubscriptionId, stripeCustomerId }
  }

  it.each([
    { label: 'on its first scheduled attempt', attemptCount: 1 },
    { label: 'with no attempt counted, as a charge outside the retry schedule', attemptCount: 0 },
  ])('blocks its payer $label', async ({ attemptCount }) => {
    const payer = await createPastDuePro()

    await handleInvoicePaymentFailed(failedInvoiceEvent(payer, attemptCount))

    expect(await blockedUserIds([payer.userId])).toEqual([payer.userId])
  })

  it.each([
    { label: 'paid', status: 'paid' },
    { label: 'voided', status: 'void' },
  ])('blocks nobody when the invoice was $label before the event arrived', async ({ status }) => {
    const payer = await createPastDuePro()
    stripeStub.invoices.retrieve.mockResolvedValue({ status, attempt_count: 1 })

    await handleInvoicePaymentFailed(failedInvoiceEvent(payer, 1))

    expect(await blockedUserIds([payer.userId])).toEqual([])
  })

  it('blocks its payer on an uncounted failure of an overage invoice, a debt of its own', async () => {
    const payer = await createPastDuePro()
    stripeStub.subscriptions.retrieve.mockResolvedValue({ status: 'active' })

    await handleInvoicePaymentFailed(
      createMockStripeEvent(
        'invoice.payment_failed',
        {
          id: `in_${generateId()}`,
          object: 'invoice',
          amount_due: 1200,
          attempt_count: 0,
          billing_reason: 'manual',
          customer: payer.stripeCustomerId,
          currency: 'usd',
          metadata: {
            subscriptionId: payer.stripeSubscriptionId,
            type: 'overage_threshold_billing',
          },
        },
        { id: `evt_${generateId()}` }
      )
    )

    expect(await blockedUserIds([payer.userId])).toEqual([payer.userId])
  })

  it('blocks its payer when the invoice was written off as uncollectible, which is still owed', async () => {
    const payer = await createPastDuePro()
    stripeStub.invoices.retrieve.mockResolvedValue({ status: 'uncollectible', attempt_count: 4 })

    await handleInvoicePaymentFailed(failedInvoiceEvent(payer, 4))

    expect(await blockedUserIds([payer.userId])).toEqual([payer.userId])
  })

  it('blocks its payer once Stripe has since counted an attempt, whatever the event said', async () => {
    const payer = await createPastDuePro()
    stripeStub.subscriptions.retrieve.mockResolvedValue({ status: 'active' })
    stripeStub.invoices.retrieve.mockResolvedValue({ status: 'open', attempt_count: 1 })

    await handleInvoicePaymentFailed(failedInvoiceEvent(payer, 0))

    expect(await blockedUserIds([payer.userId])).toEqual([payer.userId])
  })

  it('leaves an active plan its access while an uncounted charge awaits the customer', async () => {
    const payer = await createPastDuePro()
    stripeStub.subscriptions.retrieve.mockResolvedValue({ status: 'active' })

    await handleInvoicePaymentFailed(failedInvoiceEvent(payer, 0))

    expect(await blockedUserIds([payer.userId])).toEqual([])
  })

  it('keeps its payer blocked when another invoice for the plan is paid while it stays unpaid', async () => {
    const payer = await createPastDuePro()
    const failed = {
      id: `in_${generateId()}`,
      object: 'invoice',
      amount_due: 25500,
      attempt_count: 0,
      attempted: true,
      billing_reason: 'subscription_update',
      collection_method: 'charge_automatically',
      customer: payer.stripeCustomerId,
      currency: 'usd',
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: payer.stripeSubscriptionId },
      },
    }
    await handleInvoicePaymentFailed(
      createMockStripeEvent('invoice.payment_failed', failed, { id: `evt_${generateId()}` })
    )
    stripeStub.invoices.list.mockImplementation(async function* () {
      yield failed
    })

    await handleInvoicePaymentSucceeded(
      createMockStripeEvent(
        'invoice.payment_succeeded',
        {
          id: `in_${generateId()}`,
          object: 'invoice',
          amount_paid: 1200,
          billing_reason: 'manual',
          customer: payer.stripeCustomerId,
          currency: 'usd',
          metadata: {
            subscriptionId: payer.stripeSubscriptionId,
            type: 'overage_threshold_billing',
          },
        },
        { id: `evt_${generateId()}` }
      )
    )

    expect(await blockedUserIds([payer.userId])).toEqual([payer.userId])
  })

  it("lifts its payer's block when the other open invoice for the plan was never attempted", async () => {
    const payer = await createPastDuePro()
    await handleInvoicePaymentFailed(failedInvoiceEvent(payer, 1))
    stripeStub.invoices.list.mockImplementation(async function* () {
      yield {
        id: `in_${generateId()}`,
        object: 'invoice',
        amount_due: 2500,
        attempt_count: 0,
        attempted: false,
        collection_method: 'charge_automatically',
        customer: payer.stripeCustomerId,
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: payer.stripeSubscriptionId },
        },
      }
    })

    await handleInvoicePaymentSucceeded(
      createMockStripeEvent(
        'invoice.payment_succeeded',
        {
          id: `in_${generateId()}`,
          object: 'invoice',
          amount_paid: 25500,
          billing_reason: 'subscription_cycle',
          customer: payer.stripeCustomerId,
          currency: 'usd',
          parent: {
            type: 'subscription_details',
            subscription_details: { subscription: payer.stripeSubscriptionId },
          },
        },
        { id: `evt_${generateId()}` }
      )
    )

    expect(await blockedUserIds([payer.userId])).toEqual([])
  })
})

describe('a paid credit purchase', () => {
  function creditPurchase(userId: string, invoiceId: string, amountDollars: number): Stripe.Event {
    return createMockStripeEvent(
      'invoice.payment_succeeded',
      {
        id: invoiceId,
        object: 'invoice',
        metadata: {
          type: 'credit_purchase',
          entityType: 'user',
          entityId: userId,
          amountDollars: String(amountDollars),
          purchasedBy: userId,
        },
      },
      { id: `evt_${generateId()}` }
    )
  }

  async function creditBalance(userId: string): Promise<number> {
    const [row] = await db
      .select({ creditBalance: userStats.creditBalance })
      .from(userStats)
      .where(eq(userStats.userId, userId))
    return Number(row?.creditBalance)
  }

  it('adds its credit once when Stripe redelivers it after the webhook claim was lost', async () => {
    const userId = await createUser(false)
    const invoiceId = `in_${generateId()}`

    await handleInvoicePaymentSucceeded(creditPurchase(userId, invoiceId, 25))
    // A claim released by a later throw, or expired after a crash, leaves no record behind.
    await db.delete(idempotencyKey).where(like(idempotencyKey.key, `%${invoiceId}%`))
    await handleInvoicePaymentSucceeded(creditPurchase(userId, invoiceId, 25))

    expect(await creditBalance(userId)).toBe(25)
  })

  it('adds its credit once when two grants of the same invoice race', async () => {
    const userId = await createUser(false)
    const invoiceId = `in_${generateId()}`

    const outcomes = await Promise.all([
      addPrepaidCredit('user', userId, 40, { stripeInvoiceId: invoiceId }),
      addPrepaidCredit('user', userId, 40, { stripeInvoiceId: invoiceId }),
    ])

    expect(outcomes.sort()).toEqual(['added', 'already-added'])
    expect(await creditBalance(userId)).toBe(40)
  })

  it('fails without recording the grant when the payer has no balance row, so a retry adds it', async () => {
    const userId = await createUser(false)
    await db.delete(userStats).where(eq(userStats.userId, userId))
    const invoiceId = `in_${generateId()}`

    await expect(
      handleInvoicePaymentSucceeded(creditPurchase(userId, invoiceId, 15))
    ).rejects.toThrow('No credit balance to add to')

    await db.insert(userStats).values({ id: generateId(), userId })
    await handleInvoicePaymentSucceeded(creditPurchase(userId, invoiceId, 15))
    expect(await creditBalance(userId)).toBe(15)
  })
})
