import { claimCreditGrantContract } from '@/lib/api/contracts/credit-grants'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import { claimCreditGrant } from '@/lib/billing/grants/application/use-cases'

export const POST = defineInternalJsonRoute({
  contract: claimCreditGrantContract,
  auth: internalSessionAuth,
  operation: creditGrantOperations.claim,
  rateLimit: internalRateLimits.user({
    bucketName: 'credit-grants-claim',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...body, grantId: params.grantId }),
  useCase: claimCreditGrant,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
