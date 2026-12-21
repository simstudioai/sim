import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { readMemberEffectiveAccess } from '@/lib/access-grants/application/use-cases'
import { v2GetMemberEffectiveAccessContract } from '@/lib/api/contracts/v2/access-grants'
import { presentV2EffectiveAccess } from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineV2JsonRoute({
  contract: v2GetMemberEffectiveAccessContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.readEffectiveAccess,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ ...params, ...query }),
  useCase: readMemberEffectiveAccess,
  present: (access) => ({ data: presentV2EffectiveAccess(access) }),
})
