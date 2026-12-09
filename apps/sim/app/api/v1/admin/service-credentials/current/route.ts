import { readCurrentAdminCredential } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import { currentAdminCredentialContract } from '@/lib/api/contracts/admin-credentials'
import { adminApiAuth, adminApiRateLimit } from '@/lib/api/server/admin'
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
