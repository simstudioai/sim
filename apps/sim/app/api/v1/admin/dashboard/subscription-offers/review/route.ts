import { adminReviewSubscriptionOfferContract } from '@/lib/api/contracts/v1/admin/subscription-offers'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { reviewSubscriptionOfferUseCase } from '@/lib/billing/issued-subscriptions/offers/application'
import { adminSubscriptionOfferErrorPolicy } from '@/app/api/v1/admin/dashboard/subscription-offers/error-policy'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminReviewSubscriptionOfferContract,
  operation: reviewSubscriptionOfferUseCase.operation,
  useCase: reviewSubscriptionOfferUseCase,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ body }) => body,
  present: (review) => ({ data: review }),
})
