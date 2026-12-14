import { adminErrorEnvelope, adminOrchestrationErrorPolicy } from '@/lib/api/server/admin'
import type { InternalErrorPolicy } from '@/lib/api/server/routes'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { SubscriptionOfferNotFoundError } from '@/lib/billing/issued-subscriptions/offers'

/**
 * Keeps the admin API's `{ error: { code, message } }` envelope: an unknown offer is a 404, an
 * offer its terms or state refuse is a 400 with the reason, and any other classified failure keeps
 * its status under its code ({@link adminOrchestrationErrorPolicy}).
 */
export const adminSubscriptionOfferErrorPolicy: InternalErrorPolicy = {
  project(error) {
    if (error instanceof SubscriptionOfferNotFoundError) {
      return adminErrorEnvelope(404, 'NOT_FOUND', 'Subscription offer not found')
    }
    if (error instanceof IssuedSubscriptionError) {
      return adminErrorEnvelope(400, 'BAD_REQUEST', error.message)
    }
    return adminOrchestrationErrorPolicy.project(error)
  },
  unhandled: adminOrchestrationErrorPolicy.unhandled,
  outage: adminOrchestrationErrorPolicy.outage,
}
