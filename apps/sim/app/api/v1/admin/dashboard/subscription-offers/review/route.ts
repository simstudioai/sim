import { adminReviewSubscriptionOfferContract } from '@/lib/api/contracts/v1/admin/subscription-offers'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { reviewSubscriptionOfferUseCase } from '@/lib/billing/issued-subscriptions/offers/application'
import { adminSubscriptionOfferErrorPolicy } from '@/app/api/v1/admin/dashboard/subscription-offers/error-policy'
import {
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
} from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminReviewSubscriptionOfferContract,
  auth: adminDashboardAuth,
  operation: reviewSubscriptionOfferUseCase.operation,
  useCase: reviewSubscriptionOfferUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ body }) => body,
  present: (review) => ({ data: review }),
})
