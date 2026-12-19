import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { readMemberEffectiveAccess } from '@/lib/access-grants/application/use-cases'
import { readEffectiveAccessContract } from '@/lib/api/contracts/access-grants'
import { presentEffectiveAccess } from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import { internalAccessGrantReadLimit } from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: readEffectiveAccessContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.readEffectiveAccess,
  rateLimit: internalAccessGrantReadLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, ...query }),
  useCase: readMemberEffectiveAccess,
  present: (access) => ({ access: presentEffectiveAccess(access) }),
})
