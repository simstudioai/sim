import { bulkIssueCreditGrantsContract } from '@/lib/api/contracts/credit-grants'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import { bulkIssueCreditGrants } from '@/lib/billing/grants/application/use-cases'

// 100 rows whose 2,000-unit reasons are sent as \uXXXX escapes need about 1.5 MB.
const BULK_MAX_BODY_BYTES = 2_000_000

export const POST = defineInternalJsonRoute({
  contract: bulkIssueCreditGrantsContract,
  auth: adminApiAuth,
  operation: creditGrantOperations.bulkIssue,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: bulkIssueCreditGrants,
  parseOptions: { maxBodyBytes: BULK_MAX_BODY_BYTES },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
