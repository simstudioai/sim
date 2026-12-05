import { bulkIssueCreditGrantsContract } from '@/lib/api/contracts/credit-grants'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import { bulkIssueCreditGrants } from '@/lib/billing/grants/application/use-cases'

export const POST = defineInternalJsonRoute({
  contract: bulkIssueCreditGrantsContract,
  auth: adminApiAuth,
  operation: creditGrantOperations.bulkIssue,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: bulkIssueCreditGrants,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
