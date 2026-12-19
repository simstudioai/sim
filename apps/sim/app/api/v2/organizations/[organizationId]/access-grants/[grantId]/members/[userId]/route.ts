import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { removeAccessGrantMember } from '@/lib/access-grants/application/use-cases'
import { v2RemoveAccessGrantMemberContract } from '@/lib/api/contracts/v2/access-grants'
import { presentAccessGrantWithImpact } from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const DELETE = defineV2JsonRoute({
  contract: v2RemoveAccessGrantMemberContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.removeMember,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: removeAccessGrantMember,
  present: (result) => ({ data: presentAccessGrantWithImpact(result) }),
})
