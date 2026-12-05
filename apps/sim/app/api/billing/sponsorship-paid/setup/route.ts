import { paidSetupContract } from '@/lib/api/contracts/paid-continuation'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { setupPaidContinuation } from '@/lib/billing/paid-continuation/application'
import { paidContinuationOperations } from '@/lib/billing/paid-continuation/operations'

export const POST = defineInternalJsonRoute({
  contract: paidSetupContract,
  auth: internalSessionAuth,
  operation: paidContinuationOperations.setup,
  rateLimit: internalRateLimits.user({ bucketName: 'sponsorship-paid-setup' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: setupPaidContinuation,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
