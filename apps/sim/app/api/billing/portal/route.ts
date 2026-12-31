import { createBillingPortalContract } from '@/lib/api/contracts/subscription'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  billingPortalOperations,
  openBillingPortal,
} from '@/lib/billing/application/billing-portal'

export const dynamic = 'force-dynamic'

export const POST = defineInternalJsonRoute({
  contract: createBillingPortalContract,
  auth: internalSessionAuth,
  operation: billingPortalOperations.open,
  rateLimit: internalRateLimits.user({ bucketName: 'billing-portal' }),
  errorPolicy: {
    ...internalOrchestrationErrorPolicy,
    unhandled: () =>
      internalErrorResponse(500, { error: 'Failed to create billing portal session' }),
  },
  mapInput: ({ body }) => body,
  useCase: openBillingPortal,
  present: (data) => data,
})
