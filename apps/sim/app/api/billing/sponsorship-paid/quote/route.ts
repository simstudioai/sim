import { paidQuoteContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { quotePaidContinuation } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const POST = defineInternalJsonRoute({
  contract: paidQuoteContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.quote,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-quote' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: quotePaidContinuation,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
