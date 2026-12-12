import {
  adminIssueSubscriptionOffersContract,
  adminListSubscriptionOffersContract,
} from '@/lib/api/contracts/v1/admin/subscription-offers'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import {
  issueSubscriptionOffersUseCase,
  listSubscriptionOffersUseCase,
} from '@/lib/billing/issued-subscriptions/offers/application'
import { adminSubscriptionOfferErrorPolicy } from '@/app/api/v1/admin/dashboard/subscription-offers/error-policy'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminListSubscriptionOffersContract,
  operation: listSubscriptionOffersUseCase.operation,
  useCase: listSubscriptionOffersUseCase,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ query }) => query,
})

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminIssueSubscriptionOffersContract,
  operation: issueSubscriptionOffersUseCase.operation,
  useCase: issueSubscriptionOffersUseCase,
  errorPolicy: adminSubscriptionOfferErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ body }) => ({ offers: body.offers }),
  present: (result) => ({ data: result }),
})
