import { listAdminUsers } from '@/lib/admin/users/application'
import { adminV1ListUsersContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListUsersContract,
  operation: listAdminUsers.operation,
  useCase: listAdminUsers,
  errorPolicy: adminErrorPolicy('Failed to list users'),
  mapInput: ({ query }) => query,
})
