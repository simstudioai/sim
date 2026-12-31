import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { addAccessGrantMembers } from '@/lib/access-grants/application/use-cases'
import { v2AddAccessGrantMembersContract } from '@/lib/api/contracts/v2/access-grants'
import {
  presentAccessGrantDetail,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const POST = defineV2JsonRoute({
  contract: v2AddAccessGrantMembersContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.addMembers,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, members: readAccessGrantPeople(body.members) }),
  useCase: addAccessGrantMembers,
  present: ({ grant, added }) => ({
    data: { grant: presentAccessGrantDetail(grant), addedUserIds: added },
  }),
})
