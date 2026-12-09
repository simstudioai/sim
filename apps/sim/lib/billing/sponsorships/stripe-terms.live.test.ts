/**
 * Checks the sponsored Enterprise correlation against real Stripe test mode.
 *
 * `enterprise-outbox.test.ts` builds Stripe subscriptions by hand, so it cannot show what Stripe
 * actually returns for a subscription created with the sponsorship terms: whether `discounts`
 * comes back as ids or objects, and where the coupon sits on a discount at the pinned API version.
 * This creates the subscription with the same parameters `enterprise-provisioning.ts` sends, reads
 * it back the way the Enterprise webhook does, and runs the real correlation guard on the result.
 *
 * Enable with `STRIPE_TEST_SECRET_KEY=sk_test_...`; any other key is refused. Every object hangs
 * off a test clock, and deleting the clock at the end deletes its customer and subscription.
 * The shared `sim_sponsorship_100` coupon is left in place, as production leaves it.
 */
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { INVOICE_DAYS_UNTIL_DUE } from '@/lib/billing/constants'
import {
  type EnterpriseProvisionPayload,
  enterpriseOperationMatchesStripeSubscription,
  SPONSORED_ENTERPRISE_PROVISION_PAYLOAD_VERSION,
} from '@/lib/billing/enterprise-outbox'
import {
  ensureSponsorshipCoupon,
  sponsorshipSubscriptionTerms,
} from '@/lib/billing/issued-subscriptions/sponsorship'

const key = process.env.STRIPE_TEST_SECRET_KEY ?? ''
const enabled = /^(sk|rk)_test_/.test(key)
const STRIPE_TIMEOUT_MS = 60_000
const DAY_MS = 86_400_000
const ORGANIZATION_ID = 'org-sponsorship-live'
const INVOICE_AMOUNT_CENTS = 500_000
const USAGE_LIMIT_CREDITS = 1_000_000
const SEATS = 5
const TAG = { purpose: 'sponsorship-live-test' }

describe.skipIf(!enabled)('sponsored Enterprise subscription against Stripe test mode', () => {
  let stripe: Stripe
  const endsAt = new Date(Math.floor((Date.now() + 60 * DAY_MS) / 1000) * 1000).toISOString()
  let clockId = ''
  let productId = ''
  let subscriptionId = ''

  function payload(request: Partial<EnterpriseProvisionPayload['request']> = {}) {
    const sponsored = !('sponsorshipEndsAt' in request) || request.sponsorshipEndsAt !== undefined
    return {
      // As production writes it: a sponsored issue is version 3, an unsponsored one version 2.
      version: sponsored ? SPONSORED_ENTERPRISE_PROVISION_PAYLOAD_VERSION : 2,
      retryRevision: 0,
      stripeProgress: {},
      request: {
        requestKey: 'live',
        ownerUserId: 'user-live',
        organizationId: ORGANIZATION_ID,
        requestedByEmail: 'admin@example.com',
        requestedByUserId: null,
        requestedByName: 'Admin Panel',
        invoiceAmountCents: INVOICE_AMOUNT_CENTS,
        billingInterval: 'month',
        workspaceIds: [],
        invitations: [],
        usageLimitCredits: USAGE_LIMIT_CREDITS,
        prepaidBalanceCreditsAtIssuance: 0,
        seats: SEATS,
        pausePaymentCollection: false,
        sponsorshipEndsAt: endsAt,
        logoutOwnerOnApply: false,
        ...request,
      },
    } satisfies EnterpriseProvisionPayload
  }

  beforeAll(async () => {
    stripe = new Stripe(key, { apiVersion: '2025-08-27.basil' })
    const clock = await stripe.testHelpers.testClocks.create({
      frozen_time: Math.floor(Date.now() / 1000),
      name: 'sponsorship live test',
    })
    clockId = clock.id
    const customer = await stripe.customers.create({
      test_clock: clockId,
      email: 'sponsorship-live-test@example.com',
      metadata: TAG,
    })
    const product = await stripe.products.create({ name: 'Sponsorship live test', metadata: TAG })
    productId = product.id
    const price = await stripe.prices.create({
      product: productId,
      currency: 'usd',
      unit_amount: INVOICE_AMOUNT_CENTS,
      recurring: { interval: 'month' },
    })
    const subscription = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: price.id, quantity: 1 }],
      ...sponsorshipSubscriptionTerms(await ensureSponsorshipCoupon(stripe), new Date(endsAt)),
      collection_method: 'send_invoice',
      days_until_due: INVOICE_DAYS_UNTIL_DUE,
      metadata: {
        referenceId: ORGANIZATION_ID,
        invoiceAmountCents: String(INVOICE_AMOUNT_CENTS),
        usageLimitCredits: String(USAGE_LIMIT_CREDITS),
        seats: String(SEATS),
        sponsored: 'true',
        sponsorshipEndsAt: endsAt,
      },
    })
    subscriptionId = subscription.id
  }, STRIPE_TIMEOUT_MS)

  afterAll(async () => {
    if (clockId) await stripe.testHelpers.testClocks.del(clockId)
    if (productId) await stripe.products.update(productId, { active: false })
  }, STRIPE_TIMEOUT_MS)

  it(
    'matches its issuance when read with the discounts expanded, as the webhook reads it',
    async () => {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
        expand: ['discounts'],
      })
      const [discount] = subscription.discounts
      expect(typeof discount).toBe('object')
      expect(typeof discount === 'object' && discount.coupon.id).toBe('sim_sponsorship_100')
      expect(
        enterpriseOperationMatchesStripeSubscription(payload(), subscription, ORGANIZATION_ID)
      ).toBe(true)
    },
    STRIPE_TIMEOUT_MS
  )

  it(
    'does not match when read without the expansion',
    async () => {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId)
      expect(subscription.discounts.every((discount) => typeof discount === 'string')).toBe(true)
      expect(
        enterpriseOperationMatchesStripeSubscription(payload(), subscription, ORGANIZATION_ID)
      ).toBe(false)
    },
    STRIPE_TIMEOUT_MS
  )

  it(
    'does not match an issuance with a different end date or a paid one',
    async () => {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
        expand: ['discounts'],
      })
      const laterEnd = new Date(new Date(endsAt).getTime() + DAY_MS).toISOString()
      expect(
        enterpriseOperationMatchesStripeSubscription(
          payload({ sponsorshipEndsAt: laterEnd }),
          subscription,
          ORGANIZATION_ID
        )
      ).toBe(false)
      expect(
        enterpriseOperationMatchesStripeSubscription(
          payload({ sponsorshipEndsAt: undefined }),
          subscription,
          ORGANIZATION_ID
        )
      ).toBe(false)
    },
    STRIPE_TIMEOUT_MS
  )
})
