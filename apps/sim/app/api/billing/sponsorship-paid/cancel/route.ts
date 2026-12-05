import { paidCancelContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { cancelPaidContinuation } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const POST = defineInternalJsonRoute({
  contract: paidCancelContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.cancel,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-cancel' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: cancelPaidContinuation,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
