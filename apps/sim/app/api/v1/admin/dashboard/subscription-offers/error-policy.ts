import type { InternalErrorPolicy } from '@/lib/api/server/routes'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { SubscriptionOfferNotFoundError } from '@/lib/billing/issued-subscriptions/offers'
import {
  adminErrorEnvelope as adminError,
  adminOrchestrationErrorPolicy,
} from '@/app/api/v1/admin/responses'

/**
 * Keeps the admin API's `{ error: { code, message } }` envelope: an unknown offer is a 404, an
 * offer its terms or state refuse is a 400 with the reason, and any other classified failure keeps
 * its status under its code ({@link adminOrchestrationErrorPolicy}).
 */
export const adminSubscriptionOfferErrorPolicy: InternalErrorPolicy = {
  project(error) {
    if (error instanceof SubscriptionOfferNotFoundError) {
      return adminError(404, 'NOT_FOUND', 'Subscription offer not found')
    }
    if (error instanceof IssuedSubscriptionError) {
      return adminError(400, 'BAD_REQUEST', error.message)
    }
    return adminOrchestrationErrorPolicy.project(error)
  },
  unhandled: adminOrchestrationErrorPolicy.unhandled,
}
