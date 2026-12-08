import { dashboardRemoveCreditGrantContract } from '@/lib/api/contracts/credit-grants'
import { adminDashboardAuth } from '@/lib/api/server/admin/dashboard-auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import { removeCreditGrant } from '@/lib/billing/grants/application/use-cases'

export const POST = defineInternalJsonRoute({
  contract: dashboardRemoveCreditGrantContract,
  auth: adminDashboardAuth,
  operation: creditGrantOperations.remove,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...body, grantId: params.grantId }),
  useCase: removeCreditGrant,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
