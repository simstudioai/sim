import { paidRetryContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { retryPaidContinuation } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const POST = defineInternalJsonRoute({
  contract: paidRetryContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.retry,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-retry' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: retryPaidContinuation,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
