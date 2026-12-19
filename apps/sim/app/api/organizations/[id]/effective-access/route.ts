import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { readMemberEffectiveAccess } from '@/lib/access-grants/application/use-cases'
import { readEffectiveAccessContract } from '@/lib/api/contracts/access-grants'
import { presentEffectiveAccess } from '@/lib/api/server/access-grant-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: readEffectiveAccessContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.readEffectiveAccess,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:read',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, ...query }),
  useCase: readMemberEffectiveAccess,
  present: (access) => ({ access: presentEffectiveAccess(access) }),
})
