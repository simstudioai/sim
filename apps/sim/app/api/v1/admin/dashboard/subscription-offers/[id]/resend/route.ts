import { adminResendSubscriptionOfferContract } from '@/lib/api/contracts/v1/admin/subscription-offers'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { resendSubscriptionOfferUseCase } from '@/lib/billing/issued-subscriptions/offers/application'
import { adminSubscriptionOfferErrorPolicy } from '@/app/api/v1/admin/dashboard/subscription-offers/error-policy'
import { adminValidationErrorResponse } from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminResendSubscriptionOfferContract,
  auth: adminDashboardAuth,
  operation: resendSubscriptionOfferUseCase.operation,
  useCase: resendSubscriptionOfferUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  parseOptions: { validationErrorResponse: adminValidationErrorResponse },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params }) => ({ offerId: params.id }),
  present: (offer) => ({ data: offer }),
})
