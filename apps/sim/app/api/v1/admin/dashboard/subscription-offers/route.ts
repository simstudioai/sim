import {
  adminIssueSubscriptionOffersContract,
  adminListSubscriptionOffersContract,
} from '@/lib/api/contracts/v1/admin/subscription-offers'
import { adminApiRateLimit, adminDashboardAuth } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import {
  issueSubscriptionOffersUseCase,
  listSubscriptionOffersUseCase,
} from '@/lib/billing/issued-subscriptions/offers/application'
import { adminSubscriptionOfferErrorPolicy } from '@/app/api/v1/admin/dashboard/subscription-offers/error-policy'
import {
  adminInvalidJsonResponse,
  adminValidationErrorResponse,
} from '@/app/api/v1/admin/responses'

export const GET = defineInternalJsonRoute({
  contract: adminListSubscriptionOffersContract,
  auth: adminDashboardAuth,
  operation: listSubscriptionOffersUseCase.operation,
  useCase: listSubscriptionOffersUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  parseOptions: { validationErrorResponse: adminValidationErrorResponse },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ query }) => query,
})

export const POST = defineInternalJsonRoute({
  contract: adminIssueSubscriptionOffersContract,
  auth: adminDashboardAuth,
  operation: issueSubscriptionOffersUseCase.operation,
  useCase: issueSubscriptionOffersUseCase,
  rateLimit: adminApiRateLimit,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  parseOptions: {
    validationErrorResponse: adminValidationErrorResponse,
    invalidJsonResponse: adminInvalidJsonResponse,
  },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ body }) => ({ offers: body.offers }),
  present: (result) => ({ data: result }),
})
