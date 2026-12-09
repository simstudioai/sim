import { getSubscriptionOfferContract } from '@/lib/api/contracts/subscription-offers'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { viewSubscriptionOffer } from '@/lib/billing/issued-subscriptions/offers/application'
import { subscriptionOfferErrorPolicy } from '@/app/api/subscription-offers/error-policy'

export const GET = defineInternalJsonRoute({
  contract: getSubscriptionOfferContract,
  operation: viewSubscriptionOffer.operation,
  useCase: viewSubscriptionOffer,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'subscription-offer-view' }),
  errorPolicy: subscriptionOfferErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => ({ offerId: params.id, token: query.token ?? null }),
})
