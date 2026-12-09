import { adminRevokeSubscriptionOfferContract } from '@/lib/api/contracts/v1/admin/subscription-offers'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { revokeSubscriptionOfferUseCase } from '@/lib/billing/issued-subscriptions/offers/application'
import { adminSubscriptionOfferErrorPolicy } from '@/app/api/v1/admin/dashboard/subscription-offers/error-policy'
import { adminValidationErrorResponse } from '@/app/api/v1/admin/responses'

export const POST = defineInternalJsonRoute({
  contract: adminRevokeSubscriptionOfferContract,
  auth: adminDashboardAuth,
  operation: revokeSubscriptionOfferUseCase.operation,
  useCase: revokeSubscriptionOfferUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  parseOptions: { validationErrorResponse: adminValidationErrorResponse },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params }) => ({ offerId: params.id }),
  present: (offer) => ({ data: offer }),
})
