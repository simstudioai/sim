import {
  dashboardIssueCreditGrantContract,
  dashboardListCreditGrantsContract,
} from '@/lib/api/contracts/credit-grants'
import { adminDashboardAuth } from '@/lib/api/server/admin/dashboard-auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { creditGrantOperations } from '@/lib/billing/grants/application/operations'
import { issueCreditGrant, listAdminCreditGrants } from '@/lib/billing/grants/application/use-cases'

export const POST = defineInternalJsonRoute({
  contract: dashboardIssueCreditGrantContract,
  auth: adminDashboardAuth,
  operation: creditGrantOperations.issue,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: issueCreditGrant,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})

export const GET = defineInternalJsonRoute({
  contract: dashboardListCreditGrantsContract,
  auth: adminDashboardAuth,
  operation: creditGrantOperations.listAdmin,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: listAdminCreditGrants,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
