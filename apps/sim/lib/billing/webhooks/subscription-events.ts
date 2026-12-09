import type Stripe from 'stripe'
import { handleSponsorshipContinuationStarted } from '@/lib/billing/sponsorships/lifecycle'
import { chargeConvertedTrial } from '@/lib/billing/trial'
import { handleManualEnterpriseSubscription } from '@/lib/billing/webhooks/enterprise'
import { SponsorshipStripeBusyError } from '@/lib/billing/webhooks/enterprise-reconciliation-lease'
import { reconcileSubscriptionSyncFromStripe } from '@/lib/billing/webhooks/subscription-sync'
import { handleSubscriptionUsageUpdate } from '@/lib/billing/webhooks/subscription-usage'

/**
 * Sim's steps for a `customer.subscription.created` or `.updated` Stripe webhook, in order.
 *
 * The paid-phase step runs first, so the reconcilers after it price a pilot that just continued
 * as its contract, not its sponsorship. A sponsorship write in progress defers that step to
 * Stripe's redelivery: the steps after it still run now, and each is idempotent on redelivery.
 */
export async function handleStripeSubscriptionChange(event: Stripe.Event): Promise<void> {
  const continuationBusy = await handleSponsorshipContinuationStarted(event).then(
    () => null,
    (error: unknown) => {
      if (error instanceof SponsorshipStripeBusyError) return error
      throw error
    }
  )
  await handleManualEnterpriseSubscription(event)
  await reconcileSubscriptionSyncFromStripe(event)
  await handleSubscriptionUsageUpdate(event)
  await chargeConvertedTrial(event)
  if (continuationBusy) throw continuationBusy
}
