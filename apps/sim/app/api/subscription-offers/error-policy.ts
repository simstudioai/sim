import {
  extendInternalErrorPolicy,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
} from '@/lib/api/server/routes'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { SubscriptionOfferEmailMismatchError } from '@/lib/billing/issued-subscriptions/offers'
import { SubscriptionOfferAcceptRefusedError } from '@/lib/billing/issued-subscriptions/offers/application'
import type { AcceptSubscriptionOfferFailure } from '@/lib/billing/issued-subscriptions/offers/claim'
import { SubscriptionOfferNotFoundError } from '@/lib/billing/issued-subscriptions/offers/issue'

const STATUS_BY_REFUSAL: Record<AcceptSubscriptionOfferFailure, number> = {
  'not-found': 404,
  'invalid-token': 400,
  expired: 400,
  revoked: 400,
  'already-claimed': 409,
  'email-mismatch': 403,
  'already-in-organization': 409,
  'invalid-workspace-selection': 400,
  'workspace-invitation-limit': 400,
  'insufficient-seats': 400,
  'setup-blocked': 400,
  unavailable: 409,
  'server-error': 500,
}

/**
 * The claim page reads the refusal's kind from `error` to choose its message, so every refusal
 * answers with that code and, when there is one, the human message beside it.
 */
export const subscriptionOfferErrorPolicy = extendInternalErrorPolicy(
  internalOrchestrationErrorPolicy,
  (error) => {
    if (error instanceof SubscriptionOfferAcceptRefusedError) {
      return internalErrorResponse(STATUS_BY_REFUSAL[error.kind], {
        error: error.kind,
        ...(error.detail ? { message: error.detail } : {}),
      })
    }
    if (error instanceof SubscriptionOfferNotFoundError) {
      return internalErrorResponse(404, { error: 'not-found' })
    }
    if (error instanceof SubscriptionOfferEmailMismatchError) {
      return internalErrorResponse(403, { error: 'email-mismatch', message: error.message })
    }
    if (error instanceof IssuedSubscriptionError) {
      return internalErrorResponse(400, { error: 'setup-blocked', message: error.message })
    }
    return null
  }
)
