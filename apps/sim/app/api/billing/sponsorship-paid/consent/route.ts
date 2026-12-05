import { paidConsentContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { consentPaidContinuation } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const POST = defineInternalJsonRoute({
  contract: paidConsentContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.consent,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-consent' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: consentPaidContinuation,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
