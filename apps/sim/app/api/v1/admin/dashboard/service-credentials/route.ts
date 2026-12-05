import { issueAdminCredential, listAdminCredentials } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import {
  issueAdminCredentialContract,
  listAdminCredentialsContract,
} from '@/lib/api/contracts/admin-credentials'
import { adminDashboardAuth } from '@/lib/api/server/admin/dashboard-auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  contract: issueAdminCredentialContract,
  auth: adminDashboardAuth,
  operation: adminCredentialOperations.issue,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: issueAdminCredential,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
export const GET = defineInternalJsonRoute({
  contract: listAdminCredentialsContract,
  auth: adminDashboardAuth,
  operation: adminCredentialOperations.list,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: listAdminCredentials,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
