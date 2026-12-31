/**
 * The Pro free trial against real PostgreSQL: which checkouts start a trial, how each card and
 * account is held to one trial (with Stripe stubbed at its client), the trial's usage limit from
 * start through conversion, and the charge when it converts.
 */
import { db } from '@sim/db'
import { organization, subscription, trialCard, user, userStats } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import Stripe from 'stripe'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertPersonalCheckoutAllowed } from '@/lib/billing/authorization'
import { PRO_TRIAL_DAYS, PRO_TRIAL_USAGE_LIMIT_DOLLARS } from '@/lib/billing/constants'
import { syncUsageLimitsFromSubscription, updateUserUsageLimit } from '@/lib/billing/core/usage'
import { setUsageLimitForCredits } from '@/lib/billing/credits/purchase'
import {
  activateSubscription,
  sendCheckoutEmailAfterRetry,
} from '@/lib/billing/subscriptions/activation'
import {
  chargeConvertedTrial,
  enforceTrialCardEligibility,
  enforceTrialCardEligibilityForCheckout,
  getProTrialCheckoutParams,
} from '@/lib/billing/trial'
import { resolveUsageUpgradePayload } from '@/lib/billing/usage-upgrade'

const { stripeStub, mockSendEmail } = vi.hoisted(() => ({
  mockSendEmail: vi.fn(),
  stripeStub: {
    invoices: { finalizeInvoice: vi.fn(), pay: vi.fn() },
    paymentMethods: { retrieve: vi.fn() },
    subscriptions: { cancel: vi.fn(), retrieve: vi.fn(), update: vi.fn() },
  },
}))

vi.mock('@/lib/messaging/email/mailer', () => ({ sendEmail: mockSendEmail }))

vi.mock('@/lib/billing/stripe-client', () => ({
  requireStripeClient: () => stripeStub,
  getStripeClient: () => stripeStub,
}))

const PRO_PLAN = 'pro_6000'
const PRO_BASE_DOLLARS = 30

const userIds: string[] = []
const organizationIds: string[] = []
const fingerprints: string[] = []

async function createUser(options: { freeTierEligible?: boolean } = {}): Promise<string> {
  const id = `trial-user-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Trial Test',
    email: `${id}@trial.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({
    id: generateId(),
    userId: id,
    freeTierEligible: options.freeTierEligible ?? true,
  })
  userIds.push(id)
  return id
}

async function addSubscription(
  referenceId: string,
  fields: { status: string; plan?: string; trialStart?: Date | null; stripeSubscriptionId?: string }
): Promise<string> {
  const id = generateId()
  const now = Date.now()
  await db.insert(subscription).values({
    id,
    plan: fields.plan ?? PRO_PLAN,
    referenceId,
    status: fields.status,
    stripeSubscriptionId: fields.stripeSubscriptionId ?? `sub_${generateId()}`,
    periodStart: new Date(now),
    periodEnd: new Date(now + PRO_TRIAL_DAYS * 86_400_000),
    trialStart: fields.trialStart ?? null,
    trialEnd: fields.trialStart ? new Date(now + PRO_TRIAL_DAYS * 86_400_000) : null,
  })
  return id
}

function trialingStripeSubscription(
  id: string,
  defaultPaymentMethod: string | null
): Stripe.Subscription {
  return {
    id,
    status: 'trialing',
    trial_start: Math.floor(Date.now() / 1000),
    default_payment_method: defaultPaymentMethod,
  } as Stripe.Subscription
}

function payer(userId: string): { plan: string; referenceId: string } {
  return { plan: PRO_PLAN, referenceId: userId }
}

function useCard(
  fingerprint: string | null,
  funding: Stripe.PaymentMethod.Card['funding'] = 'credit'
): void {
  if (fingerprint) fingerprints.push(fingerprint)
  stripeStub.paymentMethods.retrieve.mockResolvedValue({
    id: `pm_${generateId()}`,
    card: fingerprint ? { fingerprint, funding } : undefined,
  })
}

async function readLimit(userId: string): Promise<number> {
  const [stats] = await db
    .select({ currentUsageLimit: userStats.currentUsageLimit })
    .from(userStats)
    .where(eq(userStats.userId, userId))
  return Number(stats?.currentUsageLimit)
}

beforeEach(() => {
  stripeStub.invoices.finalizeInvoice.mockReset()
  stripeStub.invoices.pay.mockReset()
  stripeStub.paymentMethods.retrieve.mockReset()
  stripeStub.subscriptions.retrieve.mockReset()
  stripeStub.subscriptions.update.mockReset()
  stripeStub.subscriptions.cancel.mockReset()
  stripeStub.subscriptions.cancel.mockResolvedValue({})
  mockSendEmail.mockReset()
  mockSendEmail.mockResolvedValue({ success: true })
  stripeStub.subscriptions.update.mockResolvedValue({})
})

afterAll(async () => {
  if (fingerprints.length > 0) {
    await db.delete(trialCard).where(inArray(trialCard.fingerprint, fingerprints))
  }
  if (userIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, userIds))
    await db.delete(user).where(inArray(user.id, userIds))
  }
  if (organizationIds.length > 0) {
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
})

describe('getProTrialCheckoutParams', () => {
  it("starts a card-required trial for a new account's personal Pro checkout", async () => {
    const userId = await createUser()
    // The incomplete row the Stripe plugin writes before building the checkout.
    await addSubscription(userId, { status: 'incomplete' })

    const params = await getProTrialCheckoutParams({
      userId,
      referenceId: userId,
      planName: PRO_PLAN,
    })

    expect(params).toEqual({
      payment_method_types: ['card'],
      payment_method_collection: 'always',
      subscription_data: {
        trial_period_days: PRO_TRIAL_DAYS,
        trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
      },
    })
  })

  it('still offers the trial after an abandoned checkout', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'incomplete_expired' })

    expect(
      await getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN })
    ).not.toBeNull()
  })

  it.each([
    { label: 'Max', planName: 'pro_25000', organization: false },
    { label: 'a team plan', planName: 'team_6000', organization: false },
    { label: 'an organization checkout', planName: PRO_PLAN, organization: true },
  ])('offers no trial for $label', async ({ planName, organization }) => {
    const userId = await createUser()

    expect(
      await getProTrialCheckoutParams({
        userId,
        referenceId: organization ? `org-${generateId()}` : userId,
        planName,
      })
    ).toBeNull()
  })

  it('offers no trial to an account that already trialed', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'canceled', trialStart: new Date() })

    expect(
      await getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN })
    ).toBeNull()
  })

  it('offers no trial to an account that already paid for a plan', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'canceled' })

    expect(
      await getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN })
    ).toBeNull()
  })

  it("lets an account whose prepaid card's trial was canceled check out Pro without a trial", async () => {
    const userId = await createUser()
    const refusedSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId: refusedSubscriptionId,
    })
    useCard(`fp_${generateId()}`, 'prepaid')
    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(refusedSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'canceled' })

    const checkout = (skipTrial: boolean) =>
      getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN, skipTrial })
    expect(await checkout(false)).not.toBeNull()
    expect(await checkout(true)).toBeNull()
  })

  it('keeps the trial for an account without a prepaid refusal even when asked to skip it', async () => {
    const userId = await createUser()

    expect(
      await getProTrialCheckoutParams({
        userId,
        referenceId: userId,
        planName: PRO_PLAN,
        skipTrial: true,
      })
    ).not.toBeNull()
  })

  it("offers no trial to an account reusing a deleted account's identity", async () => {
    const userId = await createUser({ freeTierEligible: false })

    expect(
      await getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN })
    ).toBeNull()
  })
})

describe('enforceTrialCardEligibility', () => {
  it("keeps a card's first trial and records the card", async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    const fingerprint = `fp_${generateId()}`
    useCard(fingerprint)

    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(stripeSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'kept' })

    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
    const [claim] = await db.select().from(trialCard).where(eq(trialCard.fingerprint, fingerprint))
    expect(claim).toMatchObject({ userId, stripeSubscriptionId })
  })

  it('keeps the trial when the same checkout webhook is delivered again', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    useCard(`fp_${generateId()}`)
    const trial = trialingStripeSubscription(stripeSubscriptionId, 'pm_1')

    expect(await enforceTrialCardEligibility(trial, payer(userId))).toEqual({ status: 'kept' })
    expect(await enforceTrialCardEligibility(trial, payer(userId))).toEqual({ status: 'kept' })
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it("ends a second account's trial on a card that already trialed, even after the first account is deleted", async () => {
    const fingerprint = `fp_${generateId()}`
    useCard(fingerprint)
    const firstUserId = await createUser()
    const firstSubscriptionId = `sub_${generateId()}`
    await addSubscription(firstUserId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId: firstSubscriptionId,
    })
    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(firstSubscriptionId, 'pm_1'),
        payer(firstUserId)
      )
    ).toEqual({ status: 'kept' })
    await db.delete(subscription).where(eq(subscription.referenceId, firstUserId))
    await db.delete(user).where(eq(user.id, firstUserId))

    const secondUserId = await createUser()
    const secondSubscriptionId = `sub_${generateId()}`
    await addSubscription(secondUserId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId: secondSubscriptionId,
    })

    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(secondSubscriptionId, 'pm_2'),
        payer(secondUserId)
      )
    ).toEqual({ status: 'refused', refusal: 'card-already-trialed' })
    expect(stripeStub.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
      secondSubscriptionId,
      { trial_end: 'now' },
      { idempotencyKey: `end-ineligible-trial:${secondSubscriptionId}` }
    )
    const [claim] = await db.select().from(trialCard).where(eq(trialCard.fingerprint, fingerprint))
    expect(claim).toMatchObject({ userId: null, stripeSubscriptionId: firstSubscriptionId })
  })

  it('ends a trial whose card cannot be identified', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })

    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(stripeSubscriptionId, null),
        payer(userId)
      )
    ).toEqual({ status: 'refused', refusal: 'card-unidentified' })
    expect(stripeStub.subscriptions.update).toHaveBeenCalledOnce()
  })

  it("cancels a prepaid card's trial with nothing charged and leaves the account free to trial again", async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    await syncUsageLimitsFromSubscription(userId)
    const freeUserId = await createUser()
    await syncUsageLimitsFromSubscription(freeUserId)
    const fingerprint = `fp_${generateId()}`
    useCard(fingerprint, 'prepaid')

    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(stripeSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'canceled' })

    expect(stripeStub.subscriptions.cancel).toHaveBeenCalledExactlyOnceWith(
      stripeSubscriptionId,
      { invoice_now: false, prorate: false },
      { idempotencyKey: `cancel-prepaid-trial:${stripeSubscriptionId}` }
    )
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
    const [row] = await db
      .select({ status: subscription.status })
      .from(subscription)
      .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    expect(row?.status).toBe('canceled')
    expect(await readLimit(userId)).toBe(await readLimit(freeUserId))
    expect(
      await db.select().from(trialCard).where(eq(trialCard.fingerprint, fingerprint))
    ).toHaveLength(0)
    expect(
      await getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN })
    ).not.toBeNull()
  })

  it("activates nothing for a prepaid card's trial and sends one trial-not-started email", async () => {
    const userId = await createUser()
    const freeUserId = await createUser()
    await syncUsageLimitsFromSubscription(freeUserId)
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    const [row] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    useCard(`fp_${generateId()}`, 'prepaid')
    const checkout = {
      idempotencyKey: `evt_${generateId()}`,
      stripeSubscription: trialingStripeSubscription(stripeSubscriptionId, 'pm_1'),
      subscription: row,
    }

    await activateSubscription(checkout)
    await activateSubscription(checkout)

    expect(mockSendEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ subject: "Your Pro free trial didn't start" })
    )
    expect(await readLimit(userId)).toBe(await readLimit(freeUserId))
  })

  it('sends a deferred welcome email from the retried webhook only after activation finished', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    const [row] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    const trial = {
      ...trialingStripeSubscription(stripeSubscriptionId, 'pm_1'),
      trial_end: Math.floor(Date.now() / 1000) + PRO_TRIAL_DAYS * 86_400,
    }
    const kept = { status: 'kept' } as const

    await sendCheckoutEmailAfterRetry(`evt_${generateId()}`, row, trial, kept)
    expect(mockSendEmail).not.toHaveBeenCalled()

    const idempotencyKey = `evt_${generateId()}`
    stripeStub.paymentMethods.retrieve.mockRejectedValue(new Error('Stripe unavailable'))
    await activateSubscription({ idempotencyKey, stripeSubscription: trial, subscription: row })
    expect(mockSendEmail).not.toHaveBeenCalled()

    await sendCheckoutEmailAfterRetry(idempotencyKey, row, trial, kept)
    await sendCheckoutEmailAfterRetry(idempotencyKey, row, trial, kept)
    expect(mockSendEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ subject: 'Your Pro free trial has started on Sim' })
    )
  })

  it('finishes a prepaid cancel on retry without canceling in Stripe again', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'canceled',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    await db
      .update(subscription)
      .set({ metadata: { trialRefusal: 'card-prepaid' } })
      .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    useCard(`fp_${generateId()}`, 'prepaid')

    expect(
      await enforceTrialCardEligibility(
        { ...trialingStripeSubscription(stripeSubscriptionId, 'pm_1'), status: 'canceled' },
        payer(userId)
      )
    ).toEqual({ status: 'canceled' })
    expect(stripeStub.subscriptions.cancel).not.toHaveBeenCalled()
    expect(
      await getProTrialCheckoutParams({ userId, referenceId: userId, planName: PRO_PLAN })
    ).not.toBeNull()
  })

  it.each([
    { label: 'a paid plan', status: 'active' as const },
    { label: 'a trial canceled some other way', status: 'canceled' as const },
  ])('leaves $label on a prepaid card alone when a delayed check arrives', async ({ status }) => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, { status, trialStart: new Date(), stripeSubscriptionId })
    useCard(`fp_${generateId()}`, 'prepaid')

    expect(
      await enforceTrialCardEligibility(
        { ...trialingStripeSubscription(stripeSubscriptionId, 'pm_1'), status },
        payer(userId)
      )
    ).toEqual({ status: 'not-a-trial' })
    expect(stripeStub.subscriptions.cancel).not.toHaveBeenCalled()
    const [row] = await db
      .select({ status: subscription.status })
      .from(subscription)
      .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    expect(row?.status).toBe(status)
  })

  it('cancels a trial on a prepaid card Stripe gives no fingerprint', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    stripeStub.paymentMethods.retrieve.mockResolvedValue({
      id: 'pm_1',
      card: { fingerprint: null, funding: 'prepaid' },
    })

    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(stripeSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'canceled' })
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it('reports a trial that an earlier run already ended as refused, without ending it again', async () => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'active',
      trialStart: new Date(),
      stripeSubscriptionId,
    })

    expect(
      await enforceTrialCardEligibility(
        { ...trialingStripeSubscription(stripeSubscriptionId, null), status: 'active' },
        payer(userId)
      )
    ).toEqual({ status: 'refused', refusal: 'card-unidentified' })
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it.each(['debit', 'unknown'] as const)('keeps a trial on a %s card', async (funding) => {
    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    useCard(`fp_${generateId()}`, funding)

    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(stripeSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'kept' })
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it("ends an account's racing second trial and keeps the first through a redelivery", async () => {
    const userId = await createUser()
    const firstSubscriptionId = `sub_${generateId()}`
    const racingSubscriptionId = `sub_${generateId()}`
    for (const stripeSubscriptionId of [firstSubscriptionId, racingSubscriptionId]) {
      await addSubscription(userId, {
        status: 'trialing',
        trialStart: new Date(),
        stripeSubscriptionId,
      })
    }
    const firstCard = `fp_${generateId()}`

    useCard(firstCard)
    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(firstSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'kept' })

    useCard(`fp_${generateId()}`)
    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(racingSubscriptionId, 'pm_2'),
        payer(userId)
      )
    ).toEqual({ status: 'refused', refusal: 'account-already-trialed' })
    expect(stripeStub.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
      racingSubscriptionId,
      { trial_end: 'now' },
      { idempotencyKey: `end-ineligible-trial:${racingSubscriptionId}` }
    )

    useCard(firstCard)
    expect(
      await enforceTrialCardEligibility(
        trialingStripeSubscription(firstSubscriptionId, 'pm_1'),
        payer(userId)
      )
    ).toEqual({ status: 'kept' })
    expect(stripeStub.subscriptions.update).toHaveBeenCalledOnce()
  })

  it('keeps exactly one of two checkouts racing on one account', async () => {
    const userId = await createUser()
    const racing = [`sub_${generateId()}`, `sub_${generateId()}`]
    for (const stripeSubscriptionId of racing) {
      await addSubscription(userId, {
        status: 'trialing',
        trialStart: new Date(),
        stripeSubscriptionId,
      })
    }
    const cards = racing.map(() => `fp_${generateId()}`)
    fingerprints.push(...cards)
    stripeStub.paymentMethods.retrieve.mockImplementation(async (id: string) => ({
      id,
      card: { fingerprint: cards[Number(id.slice(3))], funding: 'credit' },
    }))

    const verdicts = await Promise.all(
      racing.map((stripeSubscriptionId, index) =>
        enforceTrialCardEligibility(
          trialingStripeSubscription(stripeSubscriptionId, `pm_${index}`),
          payer(userId)
        )
      )
    )

    expect(verdicts.filter((verdict) => verdict.status === 'kept')).toHaveLength(1)
    expect(stripeStub.subscriptions.update).toHaveBeenCalledOnce()
  })

  it('leaves a trial on any plan other than Pro alone', async () => {
    const userId = await createUser()

    expect(
      await enforceTrialCardEligibility(trialingStripeSubscription(`sub_${generateId()}`, 'pm_1'), {
        plan: 'team_6000',
        referenceId: userId,
      })
    ).toEqual({ status: 'not-a-trial' })
    expect(stripeStub.paymentMethods.retrieve).not.toHaveBeenCalled()
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })

  it('leaves a checkout that did not start a trial alone', async () => {
    const userId = await createUser()

    expect(
      await enforceTrialCardEligibility(
        { id: `sub_${generateId()}`, status: 'active' } as Stripe.Subscription,
        payer(userId)
      )
    ).toEqual({ status: 'not-a-trial' })
    expect(stripeStub.paymentMethods.retrieve).not.toHaveBeenCalled()
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })
})

describe('enforceTrialCardEligibilityForCheckout', () => {
  it("judges a completed checkout's trial by the subscription Sim recorded for it", async () => {
    const fingerprint = `fp_${generateId()}`
    useCard(fingerprint)
    const firstUserId = await createUser()
    const firstSubscriptionId = `sub_${generateId()}`
    await addSubscription(firstUserId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId: firstSubscriptionId,
    })
    await enforceTrialCardEligibility(
      trialingStripeSubscription(firstSubscriptionId, 'pm_1'),
      payer(firstUserId)
    )

    const userId = await createUser()
    const stripeSubscriptionId = `sub_${generateId()}`
    await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
      stripeSubscriptionId,
    })
    stripeStub.subscriptions.retrieve.mockResolvedValue(
      trialingStripeSubscription(stripeSubscriptionId, 'pm_2')
    )

    const trial = await enforceTrialCardEligibilityForCheckout({
      mode: 'subscription',
      subscription: stripeSubscriptionId,
    } as Stripe.Checkout.Session)

    expect(trial).toMatchObject({
      subscription: { plan: PRO_PLAN, referenceId: userId },
      verdict: { status: 'refused', refusal: 'card-already-trialed' },
    })
    expect(stripeStub.subscriptions.update).toHaveBeenCalledExactlyOnceWith(
      stripeSubscriptionId,
      { trial_end: 'now' },
      { idempotencyKey: `end-ineligible-trial:${stripeSubscriptionId}` }
    )
  })

  it('fails, so the webhook retries, for a trial Sim has not recorded yet', async () => {
    const stripeSubscriptionId = `sub_${generateId()}`
    stripeStub.subscriptions.retrieve.mockResolvedValue(
      trialingStripeSubscription(stripeSubscriptionId, 'pm_1')
    )

    await expect(
      enforceTrialCardEligibilityForCheckout({
        mode: 'subscription',
        subscription: stripeSubscriptionId,
      } as Stripe.Checkout.Session)
    ).rejects.toThrow('is not recorded yet')
    expect(stripeStub.subscriptions.update).not.toHaveBeenCalled()
  })
})

describe('the trial usage limit', () => {
  it("holds a trial to its allowance, lowering a limit an earlier plan left higher, until it converts to the plan's base", async () => {
    const userId = await createUser()
    await db
      .update(userStats)
      .set({ currentUsageLimit: '500', creditBalance: '2' })
      .where(eq(userStats.userId, userId))
    const subscriptionId = await addSubscription(userId, {
      status: 'trialing',
      trialStart: new Date(),
    })

    await syncUsageLimitsFromSubscription(userId)
    expect(await readLimit(userId)).toBe(PRO_TRIAL_USAGE_LIMIT_DOLLARS + 2)

    await db
      .update(subscription)
      .set({ status: 'active' })
      .where(eq(subscription.id, subscriptionId))
    await syncUsageLimitsFromSubscription(userId)
    expect(await readLimit(userId)).toBe(PRO_BASE_DOLLARS + 2)
  })

  it('raises a trial limit by granted credits from the trial allowance, not the plan base', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'trialing', trialStart: new Date() })
    await syncUsageLimitsFromSubscription(userId)

    await setUsageLimitForCredits(
      'user',
      userId,
      { plan: PRO_PLAN, status: 'trialing', sponsorship: null },
      null,
      1
    )

    expect(await readLimit(userId)).toBe(PRO_TRIAL_USAGE_LIMIT_DOLLARS + 1)
  })

  it("raises an organization's limit for credits from its seat-priced plan base, even while Stripe reports it trialing", async () => {
    const organizationId = `trial-org-${generateId()}`
    await db.insert(organization).values({
      id: organizationId,
      name: 'Trial Org',
      slug: organizationId,
      orgUsageLimit: '0',
    })
    organizationIds.push(organizationId)

    await setUsageLimitForCredits(
      'organization',
      organizationId,
      { plan: PRO_PLAN, status: 'trialing', sponsorship: null },
      3,
      1
    )

    const [org] = await db
      .select({ orgUsageLimit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, organizationId))
    expect(Number(org?.orgUsageLimit)).toBe(PRO_BASE_DOLLARS * 3 + 1)
  })

  it('refuses to raise the limit during a trial', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'trialing', trialStart: new Date() })
    await syncUsageLimitsFromSubscription(userId)

    expect(await updateUserUsageLimit(userId, 999_999)).toEqual({
      success: false,
      error: 'Usage limits can be changed once your trial ends',
    })
    expect(await readLimit(userId)).toBe(PRO_TRIAL_USAGE_LIMIT_DOLLARS)
  })
})

describe('the usage limit card', () => {
  it('tells a trialing payer usage resumes when the trial ends instead of offering a limit increase', async () => {
    const userId = `trial-payer-${generateId()}`

    const card = await resolveUsageUpgradePayload(userId, {
      billingEntity: { type: 'user', id: userId },
      payerSubscription: { plan: PRO_PLAN, status: 'trialing' },
    })

    expect(card.action).toBe('upgrade_plan')
    expect(card.message).toContain('free trial')
  })

  it("reads the trial from the account's subscription when the payer is not known", async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'trialing', trialStart: new Date() })

    const card = await resolveUsageUpgradePayload(userId)

    expect(card.action).toBe('upgrade_plan')
    expect(card.message).toContain('free trial')
  })

  it('still offers a converted Pro payer a limit increase', async () => {
    const userId = `trial-payer-${generateId()}`

    const card = await resolveUsageUpgradePayload(userId, {
      billingEntity: { type: 'user', id: userId },
      payerSubscription: { plan: PRO_PLAN, status: 'active' },
    })

    expect(card.action).toBe('increase_limit')
  })
})

describe('a personal checkout during a Pro trial', () => {
  it('is refused while the personal Pro plan is still trialing, so the trial cap never restarts', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'trialing', trialStart: new Date() })

    await expect(assertPersonalCheckoutAllowed(userId)).rejects.toMatchObject({
      status: 'CONFLICT',
    })
  })

  it('is allowed once the trial has converted to a paid plan', async () => {
    const userId = await createUser()
    await addSubscription(userId, { status: 'active' })

    await expect(assertPersonalCheckoutAllowed(userId)).resolves.toBeUndefined()
  })
})

describe('chargeConvertedTrial', () => {
  /** A trial that just ran out: Stripe reports the plan active and holds its invoice as a draft. */
  async function convertedTrial(
    options: {
      plan?: string
      previousStatus?: Stripe.Subscription.Status
      invoice?: Partial<Stripe.Invoice>
    } = {}
  ): Promise<{ event: Stripe.Event; invoiceId: string }> {
    const stripeSubscriptionId = `sub_${generateId()}`
    const invoiceId = `in_${generateId()}`
    await addSubscription(await createUser(), {
      status: 'active',
      plan: options.plan,
      stripeSubscriptionId,
    })
    stripeStub.subscriptions.retrieve.mockResolvedValue({
      id: stripeSubscriptionId,
      status: 'active',
      latest_invoice: {
        id: invoiceId,
        status: 'draft',
        auto_advance: true,
        collection_method: 'charge_automatically',
        ...options.invoice,
      },
    })
    stripeStub.invoices.finalizeInvoice.mockResolvedValue({ id: invoiceId, status: 'open' })
    const event = {
      type: 'customer.subscription.updated',
      data: {
        object: { id: stripeSubscriptionId, status: 'active' },
        previous_attributes: { status: options.previousStatus ?? 'trialing' },
      },
    } as Stripe.Event
    return { event, invoiceId }
  }

  it("finalizes and charges the first paid period's draft invoice when the trial runs out", async () => {
    const { event, invoiceId } = await convertedTrial()

    await chargeConvertedTrial(event)

    expect(stripeStub.invoices.finalizeInvoice.mock.calls).toEqual([[invoiceId]])
    expect(stripeStub.invoices.pay.mock.calls).toEqual([[invoiceId]])
  })

  it('charges nothing when credit settles the invoice as it is finalized', async () => {
    const { event, invoiceId } = await convertedTrial()
    stripeStub.invoices.finalizeInvoice.mockResolvedValue({ id: invoiceId, status: 'paid' })

    await chargeConvertedTrial(event)

    expect(stripeStub.invoices.pay).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a declined card, which the payment-failed webhook blocks',
      new Stripe.errors.StripeCardError({ type: 'card_error', message: 'Declined' }),
    ],
    [
      'a refused charge, which Stripe collects later',
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        message: 'Invoice is already paid',
      }),
    ],
  ])('does not fail the webhook over %s', async (_, error) => {
    const { event } = await convertedTrial()
    stripeStub.invoices.pay.mockRejectedValue(error)

    await expect(chargeConvertedTrial(event)).resolves.toBeUndefined()
    expect(stripeStub.invoices.pay).toHaveBeenCalledOnce()
  })

  it.each([
    ['Stripe cannot return the subscription', stripeStub.subscriptions.retrieve],
    ['a concurrent delivery already finalized the invoice', stripeStub.invoices.finalizeInvoice],
  ])('leaves the charge to Stripe when %s', async (_, failingCall) => {
    const { event } = await convertedTrial()
    failingCall.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: 'invalid_request_error',
        message: 'Refused',
      })
    )

    await expect(chargeConvertedTrial(event)).resolves.toBeUndefined()
    expect(stripeStub.invoices.pay).not.toHaveBeenCalled()
  })

  it.each([
    ['an invoice already finalized', { invoice: { status: 'open' as const } }],
    ['a draft whose collection is paused', { invoice: { auto_advance: false } }],
    ['an invoice the payer is sent', { invoice: { collection_method: 'send_invoice' as const } }],
    ['a past-due plan that recovered', { previousStatus: 'past_due' as const }],
    ['a plan other than Pro', { plan: 'team_6000' }],
  ])('leaves %s alone', async (_, options) => {
    const { event } = await convertedTrial(options)

    await chargeConvertedTrial(event)

    expect(stripeStub.invoices.finalizeInvoice).not.toHaveBeenCalled()
    expect(stripeStub.invoices.pay).not.toHaveBeenCalled()
  })
})
