import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { listAccessItemHolders } from '@/lib/access-grants/application/use-cases'
import { listAccessItemHoldersContract } from '@/lib/api/contracts/access-grants'
import { presentAccessItemHolders } from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import { internalAccessGrantReadLimit } from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: listAccessItemHoldersContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.listItemHolders,
  rateLimit: internalAccessGrantReadLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, ...query }),
  useCase: listAccessItemHolders,
  present: (holders) => ({ holders: presentAccessItemHolders(holders) }),
})
