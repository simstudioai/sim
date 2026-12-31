import { revokeAdminCredential } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import { revokeAdminCredentialContract } from '@/lib/api/contracts/admin-credentials'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: revokeAdminCredentialContract,
  operation: adminCredentialOperations.revoke,
  mapInput: ({ params }) => params,
  useCase: revokeAdminCredential,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
