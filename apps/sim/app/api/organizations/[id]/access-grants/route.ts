import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import { createAccessGrant, listAccessGrants } from '@/lib/access-grants/application/use-cases'
import {
  createAccessGrantContract,
  listAccessGrantsContract,
} from '@/lib/api/contracts/access-grants'
import {
  presentAccessGrant,
  presentAccessGrantDetail,
  readAccessGrantChanges,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  internalAccessGrantReadLimit,
  internalAccessGrantWriteLimit,
} from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'

export const GET = defineInternalJsonRoute({
  contract: listAccessGrantsContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.list,
  rateLimit: internalAccessGrantReadLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, ...query }),
  useCase: listAccessGrants,
  present: (grants) => ({ grants: grants.map(presentAccessGrant) }),
})

export const POST = defineInternalJsonRoute({
  contract: createAccessGrantContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.create,
  rateLimit: internalAccessGrantWriteLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    ...readAccessGrantChanges(body),
    members: body.members ? readAccessGrantPeople(body.members) : undefined,
  }),
  useCase: createAccessGrant,
  present: (grant) => ({ grant: presentAccessGrantDetail(grant) }),
})
