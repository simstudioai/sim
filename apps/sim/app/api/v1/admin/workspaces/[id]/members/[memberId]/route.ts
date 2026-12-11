import {
  getAdminWorkspaceMember,
  removeAdminWorkspaceMember,
  updateAdminWorkspaceMember,
} from '@/lib/admin/workspaces/members'
import {
  adminV1GetWorkspaceMemberContract,
  adminV1RemoveWorkspaceMemberContract,
  adminV1UpdateWorkspaceMemberContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetWorkspaceMemberContract,
  operation: getAdminWorkspaceMember.operation,
  useCase: getAdminWorkspaceMember,
  errorPolicy: adminErrorPolicy('Failed to get workspace member'),
  mapInput: ({ params }) => ({ workspaceId: params.id, memberId: params.memberId }),
})

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateWorkspaceMemberContract,
  operation: updateAdminWorkspaceMember.operation,
  useCase: updateAdminWorkspaceMember,
  errorPolicy: adminErrorPolicy('Failed to update workspace member'),
  mapInput: ({ params, body }) => ({
    workspaceId: params.id,
    memberId: params.memberId,
    permissions: body.permissions,
  }),
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1RemoveWorkspaceMemberContract,
  operation: removeAdminWorkspaceMember.operation,
  useCase: removeAdminWorkspaceMember,
  errorPolicy: adminErrorPolicy('Failed to remove workspace member'),
  mapInput: ({ params }) => ({ workspaceId: params.id, memberId: params.memberId }),
})
