import { acceptSubscriptionOfferContract } from '@/lib/api/contracts/subscription-offers'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { claimSubscriptionOffer } from '@/lib/billing/issued-subscriptions/offers/application'
import { subscriptionOfferErrorPolicy } from '@/app/api/subscription-offers/error-policy'

export const POST = defineInternalJsonRoute({
  contract: acceptSubscriptionOfferContract,
  operation: claimSubscriptionOffer.operation,
  useCase: claimSubscriptionOffer,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({
    bucketName: 'subscription-offer-accept',
    config: { maxTokens: 10, refillRate: 10, refillIntervalMs: 60_000 },
  }),
  errorPolicy: subscriptionOfferErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, body }) => ({
    offerId: params.id,
    token: body.token,
    workspaceIds: body.workspaceIds,
  }),
  present: (result) => ({ success: true as const, ...result }),
})
