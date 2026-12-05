import { listRecipientCreditGrantsContract } from '@/lib/api/contracts/credit-grants'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import { listRecipientCreditGrants } from '@/lib/billing/grants/application/use-cases'

export const GET = defineInternalJsonRoute({
  contract: listRecipientCreditGrantsContract,
  auth: internalSessionAuth,
  operation: creditGrantOperations.listRecipient,
  rateLimit: internalRateLimits.user({
    bucketName: 'credit-grants-listRecipient',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: listRecipientCreditGrants,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
