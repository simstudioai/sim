import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  deleteAccessGrant,
  getAccessGrant,
  updateAccessGrant,
} from '@/lib/access-grants/application/use-cases'
import {
  v2DeleteAccessGrantContract,
  v2GetAccessGrantContract,
  v2UpdateAccessGrantContract,
} from '@/lib/api/contracts/v2/access-grants'
import {
  presentAccessGrantWithImpact,
  readAccessGrantChanges,
} from '@/lib/api/server/access-grant-presenters'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2PermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineV2JsonRoute({
  contract: v2GetAccessGrantContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.read,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getAccessGrant,
  present: (result) => ({ data: presentAccessGrantWithImpact(result) }),
})

export const PATCH = defineV2JsonRoute({
  contract: v2UpdateAccessGrantContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.update,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, changes: readAccessGrantChanges(body) }),
  useCase: updateAccessGrant,
  present: (result) => ({ data: presentAccessGrantWithImpact(result) }),
})

export const DELETE = defineV2JsonRoute({
  contract: v2DeleteAccessGrantContract,
  auth: v2ApiKeyAuth,
  operation: accessGrantOperations.delete,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2PermissionGroupErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: deleteAccessGrant,
  present: ({ id }) => ({ data: { id, deleted: true as const } }),
})
