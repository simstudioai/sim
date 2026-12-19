import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { removeAccessGrantMember } from '@/lib/access-grants/application/use-cases'
import { removeAccessGrantMemberContract } from '@/lib/api/contracts/access-grants'
import { presentAccessGrantWithImpact } from '@/lib/api/server/access-grant-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const DELETE = defineInternalJsonRoute({
  contract: removeAccessGrantMemberContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.removeMember,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:write',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    userId: params.userId,
  }),
  useCase: removeAccessGrantMember,
  present: presentAccessGrantWithImpact,
})
