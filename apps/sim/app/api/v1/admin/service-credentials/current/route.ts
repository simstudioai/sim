import { readCurrentAdminCredential } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import { currentAdminCredentialContract } from '@/lib/api/contracts/admin-credentials'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  contract: currentAdminCredentialContract,
  auth: adminApiAuth,
  operation: adminCredentialOperations.current,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: () => ({}),
  useCase: readCurrentAdminCredential,
  present: ({ principal }) => ({ principal }),
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
