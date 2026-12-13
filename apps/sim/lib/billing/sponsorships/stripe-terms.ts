import { toRecord } from '@sim/utils/object'
import type Stripe from 'stripe'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions/owner-organization'
import { toStripeSeconds, toWholeSecond } from '@/lib/billing/sponsorships/dates'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'

/** Whether the `sponsored-subscriptions` flag lets sponsorships be issued. Remove in SIM-941. */
export async function isSponsorshipIssueEnabled(): Promise<boolean> {
  return isFeatureEnabled('sponsored-subscriptions')
}

/**
 * Refuses a sponsorship issue, or a sponsored offer, while the `sponsored-subscriptions` flag is
 * off. Remove in SIM-941.
 */
export async function assertSponsorshipIssueEnabled(): Promise<void> {
  if (await isSponsorshipIssueEnabled()) return
  throw new IssuedSubscriptionError(
    'Sponsored subscriptions are not enabled on this deployment yet. Paid Enterprise offers are still available.'
  )
}

/**
 * The one Stripe coupon every sponsorship applies: 100% off, forever. Sharing it keeps Stripe
 * free of a coupon per sponsorship; the subscription's `cancel_at`, not the coupon, ends it.
 */
export const SPONSORSHIP_COUPON_ID = 'sim_sponsorship_100'

/** The earliest a sponsorship may end, so an issue cannot produce an already-ending plan. */
const MIN_SPONSORSHIP_MS = 24 * 60 * 60 * 1000
/** The latest a sponsorship may end; longer free access is a contract, not a sponsorship. */
const MAX_SPONSORSHIP_MS = 2 * 366 * 24 * 60 * 60 * 1000

/**
 * The validated end of a sponsorship, from an ISO timestamp. Refuses one less than a day or more
 * than two years away.
 */
export function parseSponsorshipEnd(endsAt: string, now: Date = new Date()): Date {
  // Stripe dates are whole seconds, so the end is stored on one (the table checks it).
  const end = toWholeSecond(new Date(endsAt))
  if (!Number.isFinite(end.getTime())) {
    throw new IssuedSubscriptionError('Sponsorship end date is invalid')
  }
  const fromNow = end.getTime() - now.getTime()
  if (fromNow < MIN_SPONSORSHIP_MS) {
    throw new IssuedSubscriptionError('Sponsorship must end at least one day from now')
  }
  if (fromNow > MAX_SPONSORSHIP_MS) {
    throw new IssuedSubscriptionError('Sponsorship cannot end more than two years from now')
  }
  return end
}

/**
 * Refuses an end date that would make a sponsorship run more than two years from its start, so
 * repeated extensions cannot stretch it past the cap an issue enforces.
 */
export function assertSponsorshipLength(end: Date, startedAt: Date): void {
  if (end.getTime() - startedAt.getTime() > MAX_SPONSORSHIP_MS) {
    throw new IssuedSubscriptionError('Sponsorship cannot run more than two years')
  }
}

/**
 * Returns the shared sponsorship coupon, creating it on first use. A concurrent create loses with
 * `resource_already_exists`, which is the same coupon, so it is read back.
 */
export async function ensureSponsorshipCoupon(stripe: Stripe): Promise<string> {
  try {
    const coupon = await stripe.coupons.retrieve(SPONSORSHIP_COUPON_ID)
    assertSponsorshipCoupon(coupon)
    return coupon.id
  } catch (error) {
    if (!isStripeResourceMissing(error)) throw error
  }
  try {
    const coupon = await stripe.coupons.create({
      id: SPONSORSHIP_COUPON_ID,
      name: 'Sim sponsorship',
      percent_off: 100,
      duration: 'forever',
    })
    return coupon.id
  } catch (error) {
    if (!isStripeResourceExists(error)) throw error
    const coupon = await stripe.coupons.retrieve(SPONSORSHIP_COUPON_ID)
    assertSponsorshipCoupon(coupon)
    return coupon.id
  }
}

function isSponsorshipCoupon(coupon: Stripe.Coupon): boolean {
  return coupon.percent_off === 100 && coupon.duration === 'forever' && coupon.valid
}

/** A coupon edited in the Stripe dashboard must not silently start charging sponsored orgs. */
function assertSponsorshipCoupon(coupon: Stripe.Coupon): void {
  if (!isSponsorshipCoupon(coupon)) {
    throw new Error('The Stripe sponsorship coupon is not a valid 100% forever coupon')
  }
}

/**
 * Whether a Stripe subscription carries exactly the terms {@link sponsorshipSubscriptionTerms}
 * sets for a sponsorship ending at `endsAt`: the one valid 100% coupon and that `cancel_at`. The
 * subscription must be read with `expand: ['discounts']`; an unexpanded discount does not match.
 */
export function hasSponsorshipSubscriptionTerms(
  stripeSubscription: Stripe.Subscription,
  endsAt: Date
): boolean {
  const discounts = stripeSubscription.discounts ?? []
  const [discount] = discounts
  return (
    stripeSubscription.cancel_at === toStripeSeconds(endsAt) &&
    discounts.length === 1 &&
    typeof discount === 'object' &&
    discount.coupon.id === SPONSORSHIP_COUPON_ID &&
    isSponsorshipCoupon(discount.coupon)
  )
}

/**
 * Whether a Stripe subscription still carries the sponsorship coupon. Read with
 * `expand: ['discounts']`; an unexpanded discount is an id and does not count. A continued
 * sponsorship loses the coupon when its paid phase starts.
 */
export function carriesSponsorshipCoupon(stripeSubscription: Stripe.Subscription): boolean {
  return (stripeSubscription.discounts ?? []).some(
    (discount) => typeof discount === 'object' && discount.coupon.id === SPONSORSHIP_COUPON_ID
  )
}

function stripeErrorCode(error: unknown): string | undefined {
  const { code } = toRecord(error)
  return typeof code === 'string' ? code : undefined
}

/** Whether a Stripe call failed because the object it named does not exist. */
export function isStripeResourceMissing(error: unknown): boolean {
  return stripeErrorCode(error) === 'resource_missing'
}

function isStripeResourceExists(error: unknown): boolean {
  return stripeErrorCode(error) === 'resource_already_exists'
}

/**
 * The Stripe fields every sponsored subscription carries: the shared coupon and the end date.
 * Billing is by invoice, so there is no card to charge and each $0 invoice closes itself.
 */
export function sponsorshipSubscriptionTerms(
  couponId: string,
  endsAt: Date
): Pick<Stripe.SubscriptionCreateParams, 'discounts' | 'cancel_at'> {
  return {
    discounts: [{ coupon: couponId }],
    cancel_at: toStripeSeconds(endsAt),
  }
}
