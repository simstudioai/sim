import { type InternalErrorPolicy, internalErrorResponse } from '@/lib/api/server/routes'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { SubscriptionOfferNotFoundError } from '@/lib/billing/issued-subscriptions/offers'
import {
  asOrchestrationError,
  messageForOrchestrationError,
  statusForOrchestrationError,
} from '@/lib/core/orchestration/types'

function adminError(status: number, code: string, message: string) {
  return internalErrorResponse(status, { error: { code, message } })
}

/**
 * Keeps the admin API's `{ error: { code, message } }` envelope: an unknown offer is a 404, an
 * offer its terms or state refuse is a 400 with the reason, and any other classified failure keeps
 * its status under its code.
 */
export const adminSubscriptionOfferErrorPolicy: InternalErrorPolicy = {
  project(error) {
    if (error instanceof SubscriptionOfferNotFoundError) {
      return adminError(404, 'NOT_FOUND', 'Subscription offer not found')
    }
    if (error instanceof IssuedSubscriptionError) {
      return adminError(400, 'BAD_REQUEST', error.message)
    }
    const classified = asOrchestrationError(error)
    if (!classified) return null
    return adminError(
      statusForOrchestrationError(classified.code),
      classified.code.toUpperCase(),
      messageForOrchestrationError(
        { error: classified.message, errorCode: classified.code },
        'Internal server error'
      )
    )
  },
  unhandled() {
    return adminError(500, 'INTERNAL_ERROR', 'Internal server error')
  },
}
