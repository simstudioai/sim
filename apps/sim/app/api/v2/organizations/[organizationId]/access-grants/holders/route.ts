import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { listAccessItemHolders } from '@/lib/access-grants/application/use-cases'
import { v2ListAccessItemHoldersContract } from '@/lib/api/contracts/v2/access-grants'
import { presentV2AccessItemHolders } from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineV2JsonRoute({
  contract: v2ListAccessItemHoldersContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.listItemHolders,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ ...params, ...query }),
  useCase: listAccessItemHolders,
  present: (holders) => ({ data: presentV2AccessItemHolders(holders) }),
})
