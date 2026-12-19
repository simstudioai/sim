import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { listAccessItemHolders } from '@/lib/access-grants/application/use-cases'
import { listAccessItemHoldersContract } from '@/lib/api/contracts/access-grants'
import { presentAccessItemHolders } from '@/lib/api/server/access-grant-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: listAccessItemHoldersContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.listItemHolders,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:read',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, ...query }),
  useCase: listAccessItemHolders,
  present: (holders) => ({ holders: presentAccessItemHolders(holders) }),
})
