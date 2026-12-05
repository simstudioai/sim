import { db } from '@sim/db'
import { outboxEvent, sponsorshipPaidContinuation } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type Stripe from 'stripe'
import { PAID_CONTINUATION_EVENT } from '@/lib/billing/paid-continuation/events'

/** Called only after the existing Stripe plugin verifies the signature. */
export async function handlePaidContinuationEvent(event: Stripe.Event): Promise<boolean> {
  let transitionId: string | undefined
  if (event.type.startsWith('customer.subscription.')) {
    transitionId = (event.data.object as Stripe.Subscription).metadata?.simPaidContinuationId
  } else if (event.type.startsWith('subscription_schedule.')) {
    transitionId = (event.data.object as Stripe.SubscriptionSchedule).metadata
      ?.simPaidContinuationId
  } else if (event.type.startsWith('invoice.')) {
    transitionId = (event.data.object as Stripe.Invoice).parent?.subscription_details?.metadata
      ?.simPaidContinuationId
  }
  if (!transitionId) return false
  const [row] = await db
    .select({ id: sponsorshipPaidContinuation.id, state: sponsorshipPaidContinuation.state })
    .from(sponsorshipPaidContinuation)
    .where(eq(sponsorshipPaidContinuation.id, transitionId))
    .limit(1)
  if (!row) throw new Error('Unknown sponsored paid continuation in provider event')
  await db
    .insert(outboxEvent)
    .values({
      id: `sponsored-paid-webhook:${event.id}`,
      eventType: PAID_CONTINUATION_EVENT,
      payload: { continuationId: row.id, action: 'observe' },
    })
    .onConflictDoNothing()
  return true
}
