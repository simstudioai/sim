import { getAdminUser } from '@/lib/admin/users/application'
import { adminV1GetUserContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetUserContract,
  operation: getAdminUser.operation,
  useCase: getAdminUser,
  errorPolicy: adminErrorPolicy('Failed to get user'),
  mapInput: ({ params }) => params,
})
