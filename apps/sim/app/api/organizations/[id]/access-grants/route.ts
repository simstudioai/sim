import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { createAccessGrant, listAccessGrants } from '@/lib/access-grants/application/use-cases'
import {
  createAccessGrantContract,
  listAccessGrantsContract,
} from '@/lib/api/contracts/access-grants'
import {
  presentAccessGrant,
  presentAccessGrantWithImpact,
  readAccessGrantChanges,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: listAccessGrantsContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.list,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:read',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listAccessGrants,
  present: (grants) => ({ grants: grants.map(presentAccessGrant) }),
})

export const POST = defineInternalJsonRoute({
  contract: createAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.create,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:write',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    ...readAccessGrantChanges(body),
    members: body.members ? readAccessGrantPeople(body.members) : undefined,
  }),
  useCase: createAccessGrant,
  present: presentAccessGrantWithImpact,
})
