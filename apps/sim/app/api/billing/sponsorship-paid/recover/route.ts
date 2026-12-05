import { paidRecoverContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { recoverPaidContinuation } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const POST = defineInternalJsonRoute({
  contract: paidRecoverContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.recover,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-recover' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: recoverPaidContinuation,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
