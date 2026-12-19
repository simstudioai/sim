import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { removeAccessGrantMember } from '@/lib/access-grants/application/use-cases'
import { removeAccessGrantMemberContract } from '@/lib/api/contracts/access-grants'
import { presentAccessGrantWithImpact } from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import { internalAccessGrantWriteLimit } from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const DELETE = defineInternalJsonRoute({
  contract: removeAccessGrantMemberContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.removeMember,
  rateLimit: internalAccessGrantWriteLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    userId: params.userId,
  }),
  useCase: removeAccessGrantMember,
  present: presentAccessGrantWithImpact,
})
