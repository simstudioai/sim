import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { addAccessGrantMembers } from '@/lib/access-grants/application/use-cases'
import { addAccessGrantMembersContract } from '@/lib/api/contracts/access-grants'
import {
  presentAccessGrantWithImpact,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const POST = defineInternalJsonRoute({
  contract: addAccessGrantMembersContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.addMembers,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:write',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    members: readAccessGrantPeople(body.members),
  }),
  useCase: addAccessGrantMembers,
  present: presentAccessGrantWithImpact,
})
