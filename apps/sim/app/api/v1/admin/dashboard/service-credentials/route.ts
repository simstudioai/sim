import { issueAdminCredential, listAdminCredentials } from '@/lib/admin/credentials/application'
import { adminCredentialOperations } from '@/lib/admin/credentials/operations'
import {
  issueAdminCredentialContract,
  listAdminCredentialsContract,
} from '@/lib/api/contracts/admin-credentials'
import { adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: issueAdminCredentialContract,
  operation: adminCredentialOperations.issue,
  mapInput: ({ body }) => body,
  useCase: issueAdminCredential,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: listAdminCredentialsContract,
  operation: adminCredentialOperations.list,
  mapInput: ({ query }) => query,
  useCase: listAdminCredentials,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
