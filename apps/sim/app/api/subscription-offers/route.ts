import { listPendingSubscriptionOffersContract } from '@/lib/api/contracts/subscription-offers'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listPendingSubscriptionOffers } from '@/lib/billing/issued-subscriptions/offers/application'
import { subscriptionOfferErrorPolicy } from '@/app/api/subscription-offers/error-policy'

/** Open offers waiting for the signed-in user, for the "an offer is waiting for you" banner. */
export const GET = defineInternalJsonRoute({
  contract: listPendingSubscriptionOffersContract,
  operation: listPendingSubscriptionOffers.operation,
  useCase: listPendingSubscriptionOffers,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'subscription-offers-pending' }),
  errorPolicy: subscriptionOfferErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: () => ({}),
})
