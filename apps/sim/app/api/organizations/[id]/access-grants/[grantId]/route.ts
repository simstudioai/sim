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
  presentAccessGrantDetail,
  readAccessGrantChanges,
} from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  internalAccessGrantReadLimit,
  internalAccessGrantWriteLimit,
} from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: getAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.read,
  rateLimit: internalAccessGrantReadLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, grantId: params.grantId }),
  useCase: getAccessGrant,
  present: (grant) => ({ grant: presentAccessGrantDetail(grant) }),
})

export const PATCH = defineInternalJsonRoute({
  contract: updateAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.update,
  rateLimit: internalAccessGrantWriteLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    changes: readAccessGrantChanges(body),
  }),
  useCase: updateAccessGrant,
  present: ({ grant }) => ({ grant: presentAccessGrantDetail(grant) }),
})

export const DELETE = defineInternalJsonRoute({
  contract: deleteAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.delete,
  rateLimit: internalAccessGrantWriteLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, grantId: params.grantId }),
  useCase: deleteAccessGrant,
  present: () => ({ success: true as const }),
})
