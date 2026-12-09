import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { subscription } from '@sim/db/schema'
import { and, eq, notInArray } from 'drizzle-orm'
import type Stripe from 'stripe'
import { SPONSORSHIP_SETUP_RETURN_PARAM } from '@/lib/api/contracts/sponsorship'
import { getDisplayPlanName, getPlanTierDollars } from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import {
  commitSponsorshipLifecycle,
  lockLiveSponsorship,
  readSponsorshipLifecycle,
  type SponsorshipContinuationView,
  type SponsorshipKind,
  SponsorshipLifecycleError,
  sponsorshipKind,
  toContinuationView,
} from '@/lib/billing/sponsorships/lifecycle'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import {
  getEffectiveSeats,
  isSponsoredSubscription,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'

/** Marks a Checkout setup session as saving the card a sponsorship continues on. */
export const SPONSORSHIP_CONTINUATION_PURPOSE = 'sponsorship-continuation'

/**
 * The least time before the end date in which an owner can still change their choice here, so
 * the schedule is in Stripe before the sponsored phase ends.
 */
const MIN_CHANGE_WINDOW_MS = 60 * 60 * 1000

export interface SponsorshipSummary {
  kind: SponsorshipKind
  planName: string
  seats: number
  endsAt: string
  originalEndsAt: string
  continuation: SponsorshipContinuationView | null
  /** The catalog price a Team sponsorship continues at; null for Enterprise. */
  pricePerSeatDollars: number | null
  monthlyTotalDollars: number | null
}

function teamPrice(plan: string, seats: number) {
  const pricePerSeatDollars = getPlanTierDollars(plan)
  return { pricePerSeatDollars, monthlyTotalDollars: pricePerSeatDollars * seats }
}

function rowSeats(row: { plan: string; seats: number | null; metadata: unknown }): number {
  // An Enterprise row's seats live in its contract metadata; its column is always 1.
  if (sponsorshipKind(row) === 'enterprise') return getEffectiveSeats(row) || 1
  return row.seats ?? 1
}

/** The organization's live sponsorship as its billing page shows it, or null when it has none. */
export async function describeSponsorship(
  organizationId: string
): Promise<SponsorshipSummary | null> {
  const rows = await db
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
      )
    )
  const row = rows.find(isSponsoredSubscription)
  const lifecycle = row ? readSponsorshipLifecycle(row) : null
  if (!row || !lifecycle || lifecycle.endRequestedAt) return null
  const kind = sponsorshipKind(row)
  const seats = rowSeats(row)
  return {
    kind,
    planName: getDisplayPlanName(row.plan),
    seats,
    endsAt: lifecycle.endsAt,
    originalEndsAt: lifecycle.originalEndsAt,
    continuation: toContinuationView(lifecycle.continuation),
    ...(kind === 'team'
      ? teamPrice(row.plan, seats)
      : { pricePerSeatDollars: null, monthlyTotalDollars: null }),
  }
}

function assertOwnerCanChange(row: { plan: string }, endsAt: string): void {
  if (sponsorshipKind(row) === 'enterprise') {
    throw new SponsorshipLifecycleError(
      'forbidden',
      'An Enterprise sponsorship continues through your account team'
    )
  }
  if (new Date(endsAt).getTime() - Date.now() < MIN_CHANGE_WINDOW_MS) {
    throw new SponsorshipLifecycleError(
      'conflict',
      'The sponsorship ends within the hour; contact support to change how it ends'
    )
  }
}

function withSetupReturnMarker(returnUrl: string): string {
  const url = new URL(returnUrl)
  url.searchParams.delete(SPONSORSHIP_SETUP_RETURN_PARAM)
  const separator = url.search ? '&' : '?'
  // Stripe fills the placeholder in; it must reach Stripe unencoded.
  return `${url.toString()}${separator}${SPONSORSHIP_SETUP_RETURN_PARAM}={CHECKOUT_SESSION_ID}`
}

/**
 * Opens Stripe's hosted page that saves a card on the organization's customer, charging nothing.
 * The owner confirms the continuation after returning, with the session id Stripe appends.
 */
export async function startSponsorshipContinuationSetup(input: {
  organizationId: string
  actorUserId: string
  returnUrl: string
}): Promise<{ url: string }> {
  const { row, lifecycle } = await db.transaction((tx) =>
    lockLiveSponsorship(tx, input.organizationId)
  )
  assertOwnerCanChange(row, lifecycle.endsAt)
  if (lifecycle.continuation) {
    throw new SponsorshipLifecycleError(
      'conflict',
      'The organization is already continuing on paid'
    )
  }
  const priceId = getPlanByName(row.plan)?.priceId
  if (!row.stripeCustomerId || !priceId) {
    throw new SponsorshipLifecycleError('conflict', 'This sponsorship is not linked to Stripe yet')
  }
  const metadata = {
    purpose: SPONSORSHIP_CONTINUATION_PURPOSE,
    organizationId: input.organizationId,
    sponsorshipSubscriptionId: row.id,
    priceId,
    seats: String(row.seats ?? 1),
    requestedByUserId: input.actorUserId,
  }
  const session = await requireStripeClient().checkout.sessions.create({
    mode: 'setup',
    customer: row.stripeCustomerId,
    currency: 'usd',
    payment_method_types: ['card'],
    success_url: withSetupReturnMarker(input.returnUrl),
    cancel_url: input.returnUrl,
    metadata,
    setup_intent_data: { metadata },
  })
  if (!session.url) throw new Error('Stripe did not return a setup URL')
  return { url: session.url }
}

function cardLabel(paymentMethod: Stripe.PaymentMethod): string {
  const card = paymentMethod.card
  if (!card) return 'Card'
  const brand = (card.display_brand ?? card.brand)
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
  return `${brand} •••• ${card.last4}`
}

interface VerifiedCard {
  paymentMethodId: string
  setupSessionId: string
  label: string
}

/**
 * Reads the completed setup session back from Stripe and checks it saved a card for this
 * sponsorship, on its customer, at the terms the owner saw. Nothing from the client is trusted
 * past the session id.
 */
async function verifySetupSession(
  setupSessionId: string,
  row: typeof subscription.$inferSelect
): Promise<VerifiedCard> {
  const stripe = requireStripeClient()
  let session: Stripe.Checkout.Session
  try {
    session = await stripe.checkout.sessions.retrieve(setupSessionId, {
      expand: ['setup_intent.payment_method'],
    })
  } catch {
    throw new SponsorshipLifecycleError('validation', 'The card setup could not be found')
  }
  const metadata = session.metadata ?? {}
  const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id
  if (
    session.mode !== 'setup' ||
    session.status !== 'complete' ||
    metadata.purpose !== SPONSORSHIP_CONTINUATION_PURPOSE ||
    metadata.organizationId !== row.referenceId ||
    metadata.sponsorshipSubscriptionId !== row.id ||
    customerId !== row.stripeCustomerId
  ) {
    throw new SponsorshipLifecycleError(
      'validation',
      'The card setup does not belong to this sponsorship'
    )
  }
  if (
    metadata.priceId !== getPlanByName(row.plan)?.priceId ||
    metadata.seats !== String(row.seats ?? 1)
  ) {
    throw new SponsorshipLifecycleError(
      'conflict',
      'The plan changed since the card was added; add the card again'
    )
  }
  const setupIntent = session.setup_intent
  if (!setupIntent || typeof setupIntent === 'string' || setupIntent.status !== 'succeeded') {
    throw new SponsorshipLifecycleError('validation', 'The card setup did not finish')
  }
  const paymentMethod = setupIntent.payment_method
  if (!paymentMethod || typeof paymentMethod === 'string' || paymentMethod.type !== 'card') {
    throw new SponsorshipLifecycleError('validation', 'The card setup did not save a card')
  }
  return { paymentMethodId: paymentMethod.id, setupSessionId, label: cardLabel(paymentMethod) }
}

/**
 * Continues a Team sponsorship on paid from its end date, on the card the owner just saved.
 * Repeating the same confirmation returns the continuation it made; a second, different one is
 * refused while the first stands.
 */
export async function confirmSponsorshipContinuation(input: {
  organizationId: string
  actorUserId: string
  setupSessionId: string
}): Promise<SponsorshipSummary> {
  const { row: current, lifecycle: currentLifecycle } = await db.transaction((tx) =>
    lockLiveSponsorship(tx, input.organizationId)
  )
  assertOwnerCanChange(current, currentLifecycle.endsAt)
  const card = await verifySetupSession(input.setupSessionId, current)

  const changed = await db.transaction(async (tx) => {
    const locked = await lockLiveSponsorship(tx, input.organizationId)
    if (locked.row.id !== current.id) {
      throw new SponsorshipLifecycleError('conflict', 'The sponsorship changed; try again')
    }
    const existing = locked.lifecycle.continuation
    if (existing?.card?.setupSessionId === input.setupSessionId) return false
    if (existing) {
      throw new SponsorshipLifecycleError(
        'conflict',
        'The organization is already continuing on paid'
      )
    }
    await commitSponsorshipLifecycle(tx, locked, {
      continuation: {
        source: 'owner',
        requestedAt: new Date().toISOString(),
        requestedByUserId: input.actorUserId,
        card,
      },
    })
    return true
  })

  if (changed) {
    recordAudit({
      actorId: input.actorUserId,
      action: AuditAction.SPONSORSHIP_CONTINUATION_SCHEDULED,
      resourceType: AuditResourceType.SUBSCRIPTION,
      resourceId: current.id,
      description: `Owner chose to continue organization ${current.referenceId} on paid after its sponsorship`,
      metadata: { organizationId: current.referenceId, plan: current.plan, seats: current.seats },
    })
  }
  const summary = await describeSponsorship(input.organizationId)
  if (!summary) throw new Error('Sponsorship disappeared after continuing')
  return summary
}

/**
 * Withdraws the owner's choice to continue: the sponsorship again simply ends on its end date.
 * A conversion an admin made stands; the owner's account team changes that.
 */
export async function withdrawSponsorshipContinuation(input: {
  organizationId: string
  actorUserId: string
}): Promise<SponsorshipSummary> {
  const row = await db.transaction(async (tx) => {
    const locked = await lockLiveSponsorship(tx, input.organizationId)
    assertOwnerCanChange(locked.row, locked.lifecycle.endsAt)
    const continuation = locked.lifecycle.continuation
    if (!continuation) {
      throw new SponsorshipLifecycleError('conflict', 'The organization is not continuing on paid')
    }
    if (continuation.source === 'admin') {
      throw new SponsorshipLifecycleError(
        'forbidden',
        'Your account team set up this continuation; contact them to change it'
      )
    }
    await commitSponsorshipLifecycle(tx, locked, { continuation: null })
    return locked.row
  })
  recordAudit({
    actorId: input.actorUserId,
    action: AuditAction.SPONSORSHIP_CONTINUATION_WITHDRAWN,
    resourceType: AuditResourceType.SUBSCRIPTION,
    resourceId: row.id,
    description: `Owner withdrew the paid continuation of organization ${row.referenceId}`,
    metadata: { organizationId: row.referenceId, plan: row.plan },
  })
  const summary = await describeSponsorship(input.organizationId)
  if (!summary) throw new Error('Sponsorship disappeared after withdrawing')
  return summary
}
