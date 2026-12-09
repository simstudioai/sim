import type Stripe from 'stripe'
import { INVOICE_DAYS_UNTIL_DUE } from '@/lib/billing/constants'
import { toStripeSeconds } from '@/lib/billing/sponsorships/dates'
import { SPONSORSHIP_COUPON_ID } from '@/lib/billing/sponsorships/stripe-terms'

/**
 * What a sponsorship's Stripe subscription should look like: sponsored until `endsAt`, then
 * either ended (no continuation) or a paid phase on `paid`'s terms.
 *
 * Stripe accepts a schedule built from a subscription that has `cancel_at`: the schedule's one
 * phase ends at the old `cancel_at` with `end_behavior: 'cancel'`. While a schedule manages the
 * subscription, `cancel_at` cannot be written directly, so every change goes through the schedule
 * while one exists.
 */
export interface SponsorshipStripeTarget {
  endsAt: Date
  /** The seats the sponsored phase covers. */
  seats: number
  paid: SponsorshipPaidPhase | null
  /** Keys written onto the subscription now, alongside the schedule. */
  metadata: Record<string, string>
}

export interface SponsorshipPaidPhase {
  priceId: string
  quantity: number
  /** A card the owner saved (Team), or emailed invoices (an Enterprise contract). */
  collection: { kind: 'card'; paymentMethodId: string } | { kind: 'invoice' }
  interval: 'month' | 'year'
  /**
   * Keys set on the subscription when the paid phase starts. Sponsorship keys are cleared there by
   * the caller (an empty string unsets a Stripe metadata key).
   */
  metadata: Record<string, string>
}

export type SponsorshipStripeOutcome = 'cancel_at' | 'scheduled' | 'released' | 'unchanged'

function sponsoredPhase(
  subscription: Stripe.Subscription,
  startDate: number,
  endsAt: Date,
  seats: number
): Stripe.SubscriptionScheduleUpdateParams.Phase {
  const item = subscription.items.data[0]
  if (!item || subscription.items.data.length !== 1) {
    throw new Error('A sponsored Stripe subscription must have exactly one item')
  }
  return {
    start_date: startDate,
    end_date: toStripeSeconds(endsAt),
    items: [{ price: item.price.id, quantity: seats }],
    discounts: [{ coupon: SPONSORSHIP_COUPON_ID }],
    collection_method: 'send_invoice',
    invoice_settings: { days_until_due: subscription.days_until_due ?? INVOICE_DAYS_UNTIL_DUE },
  }
}

function paidPhase(
  paid: SponsorshipPaidPhase,
  endsAt: Date
): Stripe.SubscriptionScheduleUpdateParams.Phase {
  return {
    start_date: toStripeSeconds(endsAt),
    items: [{ price: paid.priceId, quantity: paid.quantity }],
    discounts: [],
    billing_cycle_anchor: 'phase_start',
    duration: { interval: paid.interval, interval_count: 1 },
    metadata: paid.metadata,
    ...(paid.collection.kind === 'card'
      ? {
          collection_method: 'charge_automatically' as const,
          default_payment_method: paid.collection.paymentMethodId,
        }
      : {
          collection_method: 'send_invoice' as const,
          invoice_settings: { days_until_due: INVOICE_DAYS_UNTIL_DUE },
        }),
  }
}

/** Start of the phase the subscription is in, which a schedule update must keep. */
function currentPhaseStart(schedule: Stripe.SubscriptionSchedule): number {
  const start = schedule.current_phase?.start_date ?? schedule.phases[0]?.start_date
  if (!start) throw new Error(`Subscription schedule ${schedule.id} has no current phase`)
  return start
}

/**
 * Makes the Stripe subscription match `target`, from whatever state an earlier attempt left it
 * in. Every step reads Stripe first, so a retry after any crash converges without idempotency
 * keys (a reused key with different parameters would fail, and the same parameters are not
 * guaranteed across retries).
 *
 * - No paid phase, no schedule: `cancel_at` moves to the end date.
 * - No paid phase, a schedule: the schedule goes back to one sponsored phase ending at the end
 *   date (which restores `cancel_at`), then is released, so the subscription is exactly as it was
 *   issued.
 * - A paid phase: the subscription is put on a schedule (created from it if needed) with the
 *   sponsored phase until the end date and the paid phase after it. The paid-phase webhook
 *   releases the schedule once that phase starts ({@link releaseContinuedSponsorshipSchedule}), and
 *   the schedule's own `end_behavior: 'release'` is the fallback, so the paid subscription then
 *   renews on its own.
 */
export async function applySponsorshipStripeTarget(
  stripe: Stripe,
  stripeSubscriptionId: string,
  target: SponsorshipStripeTarget
): Promise<SponsorshipStripeOutcome> {
  const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  const scheduleId =
    typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id

  const metadataChanged = Object.entries(target.metadata).some(
    ([key, value]) => (subscription.metadata?.[key] ?? '') !== value
  )
  if (metadataChanged) {
    await stripe.subscriptions.update(stripeSubscriptionId, { metadata: target.metadata })
  }

  if (!target.paid) {
    if (!scheduleId) {
      // Without a schedule the subscription's own item carries the sponsored seats.
      const item = subscription.items.data[0]
      const seatsDrifted = item !== undefined && item.quantity !== target.seats
      if (subscription.cancel_at === toStripeSeconds(target.endsAt) && !seatsDrifted)
        return 'unchanged'
      await stripe.subscriptions.update(stripeSubscriptionId, {
        cancel_at: toStripeSeconds(target.endsAt),
        proration_behavior: 'none',
        ...(seatsDrifted && item ? { items: [{ id: item.id, quantity: target.seats }] } : {}),
      })
      return 'cancel_at'
    }
    const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId)
    await stripe.subscriptionSchedules.update(scheduleId, {
      end_behavior: 'cancel',
      proration_behavior: 'none',
      phases: [
        sponsoredPhase(subscription, currentPhaseStart(schedule), target.endsAt, target.seats),
      ],
    })
    // Keep the end date the schedule set on the subscription; a default release can drop it and
    // leave a forever-free subscription that never ends.
    await stripe.subscriptionSchedules.release(scheduleId, { preserve_cancel_date: true })
    const released = await stripe.subscriptions.retrieve(stripeSubscriptionId)
    if (released.cancel_at !== toStripeSeconds(target.endsAt)) {
      await stripe.subscriptions.update(stripeSubscriptionId, {
        cancel_at: toStripeSeconds(target.endsAt),
        proration_behavior: 'none',
      })
    }
    return 'released'
  }

  const schedule = scheduleId
    ? await stripe.subscriptionSchedules.retrieve(scheduleId)
    : await stripe.subscriptionSchedules.create({ from_subscription: stripeSubscriptionId })
  await stripe.subscriptionSchedules.update(schedule.id, {
    end_behavior: 'release',
    proration_behavior: 'none',
    phases: [
      sponsoredPhase(subscription, currentPhaseStart(schedule), target.endsAt, target.seats),
      paidPhase(target.paid, target.endsAt),
    ],
  })
  return 'scheduled'
}

/**
 * Whether Stripe holds `target`: without a paid phase, no schedule and the subscription's
 * `cancel_at` and item quantity; with one, the schedule's sponsored phase at the target seats
 * and its paid phase starting at the end date on the paid price and quantity.
 */
export async function stripeHoldsSponsorshipTarget(
  stripe: Stripe,
  stripeSubscriptionId: string,
  target: SponsorshipStripeTarget
): Promise<boolean> {
  const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  const scheduleId =
    typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id
  if (!target.paid) {
    return (
      !scheduleId &&
      subscription.cancel_at === toStripeSeconds(target.endsAt) &&
      subscription.items.data[0]?.quantity === target.seats
    )
  }
  if (!scheduleId) return false
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId)
  const [sponsored, paid] = schedule.phases
  const paidItem = paid?.items[0]
  return (
    sponsored?.items[0]?.quantity === target.seats &&
    paid?.start_date === toStripeSeconds(target.endsAt) &&
    priceId(paidItem?.price) === target.paid.priceId &&
    paidItem?.quantity === target.paid.quantity
  )
}

function priceId(price: string | { id: string } | undefined): string | undefined {
  return typeof price === 'string' ? price : price?.id
}

/**
 * Releases the schedule that carried a sponsorship into its paid phase, once that phase started.
 * A schedule-managed subscription refuses direct cancelation changes, and the continued
 * subscription is an ordinary paid one whose cancel paths write them directly. Safe to repeat:
 * a schedule already released or ended is left alone. Returns whether it released one.
 */
export async function releaseContinuedSponsorshipSchedule(
  stripe: Stripe,
  subscription: Stripe.Subscription
): Promise<boolean> {
  const scheduleId =
    typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id
  if (!scheduleId) return false
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId)
  if (schedule.status !== 'active' && schedule.status !== 'not_started') return false
  // No `preserve_cancel_date`: the paid subscription renews on its own, so it keeps no end date.
  await stripe.subscriptionSchedules.release(scheduleId)
  return true
}

/**
 * Ends a sponsorship now. A schedule-managed subscription is canceled through its schedule,
 * which cancels the subscription with it; either way Stripe then sends `subscription.deleted`.
 */
export async function cancelSponsoredStripeSubscription(
  stripe: Stripe,
  stripeSubscriptionId: string
): Promise<void> {
  const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  if (subscription.status === 'canceled' || subscription.status === 'incomplete_expired') return
  const scheduleId =
    typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id
  if (scheduleId) {
    await stripe.subscriptionSchedules.cancel(scheduleId, { invoice_now: false, prorate: false })
    return
  }
  await stripe.subscriptions.cancel(stripeSubscriptionId, { invoice_now: false, prorate: false })
}
