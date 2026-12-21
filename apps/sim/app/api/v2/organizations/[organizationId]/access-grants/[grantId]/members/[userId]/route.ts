import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  removeAccessGrantMember,
  updateAccessGrantMember,
} from '@/lib/access-grants/application/use-cases'
import {
  v2RemoveAccessGrantMemberContract,
  v2UpdateAccessGrantMemberContract,
} from '@/lib/api/contracts/v2/access-grants'
import {
  presentAccessGrantDetail,
  readAccessGrantEndsAt,
} from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const PATCH = defineV2JsonRoute({
  contract: v2UpdateAccessGrantMemberContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.updateMember,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, endsAt: readAccessGrantEndsAt(body.endsAt) }),
  useCase: updateAccessGrantMember,
  present: (grant) => ({ data: presentAccessGrantDetail(grant) }),
})

export const DELETE = defineV2JsonRoute({
  contract: v2RemoveAccessGrantMemberContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.removeMember,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: removeAccessGrantMember,
  present: (grant) => ({ data: presentAccessGrantDetail(grant) }),
})
