import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  deleteAccessGrant,
  getAccessGrant,
  updateAccessGrant,
} from '@/lib/access-grants/application/use-cases'
import {
  deleteAccessGrantContract,
  getAccessGrantContract,
  updateAccessGrantContract,
} from '@/lib/api/contracts/access-grants'
import {
  presentAccessGrantWithImpact,
  readAccessGrantChanges,
} from '@/lib/api/server/access-grant-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

const writeLimit = internalRateLimits.user({
  bucketName: 'access-grants:write',
  config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
})

export const GET = defineInternalJsonRoute({
  contract: getAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.read,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-grants:read',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, grantId: params.grantId }),
  useCase: getAccessGrant,
  present: presentAccessGrantWithImpact,
})

export const PATCH = defineInternalJsonRoute({
  contract: updateAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.update,
  rateLimit: writeLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    changes: readAccessGrantChanges(body),
  }),
  useCase: updateAccessGrant,
  present: presentAccessGrantWithImpact,
})

export const DELETE = defineInternalJsonRoute({
  contract: deleteAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.delete,
  rateLimit: writeLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, grantId: params.grantId }),
  useCase: deleteAccessGrant,
  present: () => ({ success: true as const }),
})
