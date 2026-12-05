import { paidStatusContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getPaidContinuationStatus } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const GET = defineInternalJsonRoute({
  contract: paidStatusContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.status,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-status' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: getPaidContinuationStatus,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
