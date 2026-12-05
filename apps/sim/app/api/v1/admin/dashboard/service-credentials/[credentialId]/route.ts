import { revokeAdminCredential } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import { revokeAdminCredentialContract } from '@/lib/api/contracts/admin-credentials'
import { adminDashboardAuth } from '@/lib/api/server/admin/dashboard-auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'

export const DELETE = defineInternalJsonRoute({
  contract: revokeAdminCredentialContract,
  auth: adminDashboardAuth,
  operation: adminCredentialOperations.revoke,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: revokeAdminCredential,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
