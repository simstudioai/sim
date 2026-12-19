import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { createAccessGrant, listAccessGrants } from '@/lib/access-grants/application/use-cases'
import {
  v2CreateAccessGrantContract,
  v2ListAccessGrantsContract,
} from '@/lib/api/contracts/v2/access-grants'
import {
  presentAccessGrant,
  presentAccessGrantWithImpact,
  readAccessGrantChanges,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineV2JsonRoute({
  contract: v2ListAccessGrantsContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.list,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ ...params, ...query }),
  useCase: listAccessGrants,
  present: (grants) => ({ data: grants.map(presentAccessGrant), nextCursor: null }),
})

export const POST = defineV2JsonRoute({
  contract: v2CreateAccessGrantContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.create,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    ...params,
    ...readAccessGrantChanges(body),
    members: body.members ? readAccessGrantPeople(body.members) : undefined,
  }),
  useCase: createAccessGrant,
  present: (result) => ({ data: presentAccessGrantWithImpact(result) }),
})
