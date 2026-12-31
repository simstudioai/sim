import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  removeAccessGrantMember,
  updateAccessGrantMember,
} from '@/lib/access-grants/application/use-cases'
import {
  removeAccessGrantMemberContract,
  updateAccessGrantMemberContract,
} from '@/lib/api/contracts/access-grants'
import {
  presentAccessGrantDetail,
  readAccessGrantEndsAt,
} from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import { internalAccessGrantWriteLimit } from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const PATCH = defineInternalJsonRoute({
  contract: updateAccessGrantMemberContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.updateMember,
  rateLimit: internalAccessGrantWriteLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    userId: params.userId,
    endsAt: readAccessGrantEndsAt(body.endsAt),
  }),
  useCase: updateAccessGrantMember,
  present: (grant) => ({ grant: presentAccessGrantDetail(grant) }),
})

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
  present: (grant) => ({ grant: presentAccessGrantDetail(grant) }),
})
