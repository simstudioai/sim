/**
 * Checks the sponsorship continuation schedule against real Stripe test mode, on test clocks.
 *
 * `lifecycle.integration.ts` runs the lifecycle against a fake of Stripe's test-mode schedules.
 * Only real Stripe can show what happens when the clock reaches the end date:
 * that the paid phase charges the saved card the full price then and not before, drops the coupon,
 * clears the sponsorship metadata, renews a month later, and that a withdrawn or declined
 * continuation ends or goes past due instead.
 *
 * Each scenario builds its subscription with the sponsorship terms the Team issue sets, then changes it only
 * through `applySponsorshipStripeTarget`, as the sync handler does.
 *
 * Enable with `STRIPE_TEST_SECRET_KEY=sk_test_...`; any other key is refused. Every object hangs
 * off a test clock, and deleting the clock at the end deletes its customer and subscription. Set
 * `SPONSORSHIP_CONTINUATION_LIVE_REPORT_PATH` to write what each scenario observed as JSON.
 */
import { writeFileSync } from 'node:fs'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { INVOICE_DAYS_UNTIL_DUE } from '@/lib/billing/constants'
import {
  applySponsorshipStripeTarget,
  releaseContinuedSponsorshipSchedule,
  type SponsorshipPaidPhase,
} from '@/lib/billing/issued-subscriptions/continuation'
import {
  carriesSponsorshipCoupon,
  ensureSponsorshipCoupon,
  sponsorshipSubscriptionTerms,
} from '@/lib/billing/issued-subscriptions/sponsorship'

const key = process.env.STRIPE_TEST_SECRET_KEY ?? ''
const enabled = /^(sk|rk)_test_/.test(key)
const reportPath = process.env.SPONSORSHIP_CONTINUATION_LIVE_REPORT_PATH
const SCENARIO_TIMEOUT_MS = 600_000
const STRIPE_TIMEOUT_MS = 60_000
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const SEAT_PRICE_CENTS = 2_500
const SEATS = 3
const TAG = { purpose: 'sponsorship-continuation-live-test' }

interface Scenario {
  clockId: string
  customerId: string
  subscriptionId: string
  paymentMethodId: string
  /** The clock's frozen time when the scenario started. */
  startedAt: number
}

const report: Record<string, unknown> = {}

describe.skipIf(!enabled)('sponsorship continuation against Stripe test mode', () => {
  let stripe: Stripe
  let couponId = ''
  let productId = ''
  let priceId = ''
  const clockIds: string[] = []

  beforeAll(async () => {
    stripe = new Stripe(key, { apiVersion: '2025-08-27.basil' })
    couponId = await ensureSponsorshipCoupon(stripe)
    const product = await stripe.products.create({
      name: 'Sponsorship continuation live test',
      metadata: TAG,
    })
    productId = product.id
    const price = await stripe.prices.create({
      product: productId,
      currency: 'usd',
      unit_amount: SEAT_PRICE_CENTS,
      recurring: { interval: 'month' },
    })
    priceId = price.id
  }, STRIPE_TIMEOUT_MS)

  afterAll(async () => {
    for (const clockId of clockIds) await stripe.testHelpers.testClocks.del(clockId)
    if (productId) await stripe.products.update(productId, { active: false })
    if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  }, STRIPE_TIMEOUT_MS)

  /** A sponsored Team subscription ending `endsInDays` from the clock's start, with a saved card. */
  async function sponsoredSubscription(
    name: string,
    endsInDays: number,
    card = 'pm_card_visa'
  ): Promise<Scenario & { endsAt: Date }> {
    const startedAt = Math.floor(Date.now() / 1000)
    const clock = await stripe.testHelpers.testClocks.create({ frozen_time: startedAt, name })
    clockIds.push(clock.id)
    const customer = await stripe.customers.create({
      test_clock: clock.id,
      email: 'sponsorship-continuation-live@example.com',
      metadata: TAG,
    })
    const paymentMethod = await stripe.paymentMethods.attach(card, { customer: customer.id })
    const endsAt = new Date((startedAt + endsInDays * 86_400) * 1000)
    const subscription = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: priceId, quantity: SEATS }],
      ...sponsorshipSubscriptionTerms(couponId, endsAt),
      collection_method: 'send_invoice',
      days_until_due: INVOICE_DAYS_UNTIL_DUE,
      metadata: { sponsored: 'true', sponsorshipEndsAt: endsAt.toISOString(), ...TAG },
    })
    return {
      clockId: clock.id,
      customerId: customer.id,
      subscriptionId: subscription.id,
      paymentMethodId: paymentMethod.id,
      startedAt,
      endsAt,
    }
  }

  function paidPhase(scenario: Scenario, endsAt: Date): SponsorshipPaidPhase {
    return {
      priceId,
      quantity: SEATS,
      collection: { kind: 'card', paymentMethodId: scenario.paymentMethodId },
      interval: 'month',
      metadata: {
        sponsored: '',
        sponsorshipEndsAt: '',
        continuedFromSponsorshipAt: endsAt.toISOString(),
      },
    }
  }

  function target(endsAt: Date, paid: SponsorshipPaidPhase | null) {
    return { endsAt, seats: SEATS, paid, metadata: { sponsorshipEndsAt: endsAt.toISOString() } }
  }

  /** Advances the clock and waits until Stripe has run everything due up to then. */
  async function advance(scenario: Scenario, to: Date) {
    await stripe.testHelpers.testClocks.advance(scenario.clockId, {
      frozen_time: Math.floor(to.getTime() / 1000),
    })
    for (let attempt = 0; attempt < 120; attempt++) {
      const clock = await stripe.testHelpers.testClocks.retrieve(scenario.clockId)
      if (clock.status === 'ready') return
      if (clock.status === 'internal_failure') throw new Error(`Test clock ${clock.id} failed`)
      await sleep(2_000)
    }
    throw new Error(`Test clock ${scenario.clockId} did not settle`)
  }

  async function invoices(scenario: Scenario) {
    const listed = await stripe.invoices.list({ subscription: scenario.subscriptionId, limit: 20 })
    return listed.data
      .map((invoice) => ({
        amountDue: invoice.amount_due,
        amountPaid: invoice.amount_paid,
        status: invoice.status,
        periodStart: new Date(invoice.period_start * 1000).toISOString(),
      }))
      .reverse()
  }

  async function read(scenario: Scenario) {
    return stripe.subscriptions.retrieve(scenario.subscriptionId, { expand: ['discounts'] })
  }

  it(
    'charges nothing before the end date, the full price at it, and renews a month later',
    async () => {
      const scenario = await sponsoredSubscription('continue', 10)
      const outcome = await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(scenario.endsAt, paidPhase(scenario, scenario.endsAt))
      )
      expect(outcome).toBe('scheduled')
      const scheduled = await read(scenario)
      expect(scheduled.cancel_at).toBeNull()
      expect(carriesSponsorshipCoupon(scheduled)).toBe(true)

      await advance(scenario, new Date(scenario.endsAt.getTime() - HOUR_MS))
      const beforeEnd = await invoices(scenario)
      expect(beforeEnd.every((invoice) => invoice.amountPaid === 0)).toBe(true)

      await advance(scenario, new Date(scenario.endsAt.getTime() + 2 * HOUR_MS))
      const continued = await read(scenario)
      const atEnd = await invoices(scenario)
      expect(continued.status).toBe('active')
      expect(carriesSponsorshipCoupon(continued)).toBe(false)
      expect(continued.metadata.sponsored).toBeUndefined()
      expect(continued.metadata.sponsorshipEndsAt).toBeUndefined()
      expect(continued.metadata.continuedFromSponsorshipAt).toBe(scenario.endsAt.toISOString())
      expect(continued.collection_method).toBe('charge_automatically')
      expect(atEnd.filter((invoice) => invoice.amountPaid > 0)).toEqual([
        expect.objectContaining({ amountPaid: SEAT_PRICE_CENTS * SEATS, status: 'paid' }),
      ])

      await advance(scenario, new Date(scenario.endsAt.getTime() + 31 * DAY_MS + 2 * HOUR_MS))
      const renewed = await read(scenario)
      const afterRenewal = await invoices(scenario)
      expect(renewed.status).toBe('active')
      expect(renewed.schedule).toBeNull()
      expect(afterRenewal.filter((invoice) => invoice.amountPaid > 0)).toHaveLength(2)
      report.continue = { scheduled: outcome, beforeEnd, atEnd, afterRenewal }
    },
    SCENARIO_TIMEOUT_MS
  )

  it(
    'ends with no charge once the continuation is withdrawn',
    async () => {
      const scenario = await sponsoredSubscription('withdraw', 10)
      await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(scenario.endsAt, paidPhase(scenario, scenario.endsAt))
      )
      const outcome = await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(scenario.endsAt, null)
      )
      expect(outcome).toBe('released')
      const withdrawn = await read(scenario)
      expect(withdrawn.schedule).toBeNull()
      expect(withdrawn.cancel_at).toBe(Math.floor(scenario.endsAt.getTime() / 1000))
      expect(carriesSponsorshipCoupon(withdrawn)).toBe(true)

      await advance(scenario, new Date(scenario.endsAt.getTime() + 2 * HOUR_MS))
      const ended = await read(scenario)
      const all = await invoices(scenario)
      expect(ended.status).toBe('canceled')
      expect(all.every((invoice) => invoice.amountPaid === 0)).toBe(true)
      report.withdraw = { outcome, status: ended.status, invoices: all }
    },
    SCENARIO_TIMEOUT_MS
  )

  it(
    'moves the first charge when the end date moves while continuing',
    async () => {
      const scenario = await sponsoredSubscription('extend-continuing', 5)
      await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(scenario.endsAt, paidPhase(scenario, scenario.endsAt))
      )
      const later = new Date(scenario.endsAt.getTime() + 7 * DAY_MS)
      const outcome = await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(later, paidPhase(scenario, later))
      )
      expect(outcome).toBe('scheduled')

      await advance(scenario, new Date(scenario.endsAt.getTime() + 2 * HOUR_MS))
      const stillSponsored = await read(scenario)
      const atOldEnd = await invoices(scenario)
      expect(carriesSponsorshipCoupon(stillSponsored)).toBe(true)
      expect(atOldEnd.every((invoice) => invoice.amountPaid === 0)).toBe(true)

      await advance(scenario, new Date(later.getTime() + 2 * HOUR_MS))
      const continued = await read(scenario)
      const atNewEnd = await invoices(scenario)
      expect(carriesSponsorshipCoupon(continued)).toBe(false)
      expect(continued.metadata.continuedFromSponsorshipAt).toBe(later.toISOString())
      expect(atNewEnd.filter((invoice) => invoice.amountPaid > 0)).toHaveLength(1)
      report.extendWhileContinuing = { outcome, atOldEnd, atNewEnd }
    },
    SCENARIO_TIMEOUT_MS
  )

  it(
    'keeps a sponsorship that is not continuing running until its new end date',
    async () => {
      const scenario = await sponsoredSubscription('extend', 5)
      const later = new Date(scenario.endsAt.getTime() + 7 * DAY_MS)
      const outcome = await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(later, null)
      )
      expect(outcome).toBe('cancel_at')
      expect(
        await applySponsorshipStripeTarget(stripe, scenario.subscriptionId, target(later, null))
      ).toBe('unchanged')

      await advance(scenario, new Date(scenario.endsAt.getTime() + 2 * HOUR_MS))
      const running = await read(scenario)
      expect(running.status).toBe('active')
      expect(running.metadata.sponsorshipEndsAt).toBe(later.toISOString())

      await advance(scenario, new Date(later.getTime() + 2 * HOUR_MS))
      const ended = await read(scenario)
      const all = await invoices(scenario)
      expect(ended.status).toBe('canceled')
      expect(all.every((invoice) => invoice.amountPaid === 0)).toBe(true)
      report.extend = { outcome, statusAfterOldEnd: running.status, status: ended.status }
    },
    SCENARIO_TIMEOUT_MS
  )

  it(
    'refuses a period-end cancel while the schedule manages the paid subscription, and takes it once released',
    async () => {
      const scenario = await sponsoredSubscription('release', 10)
      await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(scenario.endsAt, paidPhase(scenario, scenario.endsAt))
      )
      await advance(scenario, new Date(scenario.endsAt.getTime() + 2 * HOUR_MS))
      const continued = await read(scenario)
      expect(continued.schedule).not.toBeNull()
      const refused = await stripe.subscriptions
        .update(scenario.subscriptionId, { cancel_at_period_end: true })
        .then(
          () => null,
          (error: unknown) => getErrorMessage(error)
        )
      expect(refused).not.toBeNull()

      expect(await releaseContinuedSponsorshipSchedule(stripe, continued)).toBe(true)
      const released = await read(scenario)
      expect(released.schedule).toBeNull()
      expect(await releaseContinuedSponsorshipSchedule(stripe, released)).toBe(false)
      await stripe.subscriptions.update(scenario.subscriptionId, { cancel_at_period_end: true })
      const canceling = await read(scenario)
      expect(canceling.status).toBe('active')
      expect(canceling.cancel_at_period_end).toBe(true)
      expect(carriesSponsorshipCoupon(canceling)).toBe(false)
      report.release = { refusedWhileScheduled: refused, cancelAtPeriodEnd: true }
    },
    SCENARIO_TIMEOUT_MS
  )

  it(
    'goes past due when the saved card is declined at the end date',
    async () => {
      const scenario = await sponsoredSubscription('declined', 5, 'pm_card_chargeCustomerFail')
      await applySponsorshipStripeTarget(
        stripe,
        scenario.subscriptionId,
        target(scenario.endsAt, paidPhase(scenario, scenario.endsAt))
      )
      await advance(scenario, new Date(scenario.endsAt.getTime() + 2 * HOUR_MS))
      const declined = await read(scenario)
      const all = await invoices(scenario)
      expect(declined.status).toBe('past_due')
      expect(carriesSponsorshipCoupon(declined)).toBe(false)
      expect(declined.metadata.sponsored).toBeUndefined()
      expect(all.at(-1)).toMatchObject({ amountDue: SEAT_PRICE_CENTS * SEATS, status: 'open' })
      report.declined = { status: declined.status, invoices: all }
    },
    SCENARIO_TIMEOUT_MS
  )
})
