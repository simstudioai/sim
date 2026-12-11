import { readCurrentAdminCredential } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import { currentAdminCredentialContract } from '@/lib/api/contracts/admin-credentials'
import { adminApiAuth, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  auth: adminApiAuth,
  contract: currentAdminCredentialContract,
  operation: adminCredentialOperations.current,
  mapInput: () => ({}),
  useCase: readCurrentAdminCredential,
  present: ({ principal }) => ({ principal }),
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
