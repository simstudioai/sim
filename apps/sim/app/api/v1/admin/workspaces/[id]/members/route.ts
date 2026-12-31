import {
  addAdminWorkspaceMember,
  listAdminWorkspaceMembers,
  removeAdminWorkspaceMemberByUser,
} from '@/lib/admin/workspaces/members'
import {
  adminV1CreateWorkspaceMemberContract,
  adminV1DeleteWorkspaceMemberContract,
  adminV1ListWorkspaceMembersContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

/**
 * `createdAt` is the member's join time; only `updatedAt` tracks role changes, so a consumer
 * detecting recently changed members reads `updatedAt`.
 */
export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListWorkspaceMembersContract,
  operation: listAdminWorkspaceMembers.operation,
  useCase: listAdminWorkspaceMembers,
  errorPolicy: adminErrorPolicy('Failed to list workspace members'),
  mapInput: ({ params, query }) => ({ workspaceId: params.id, ...query }),
})

/** Adds the user, or changes the permissions of an existing member. */
export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1CreateWorkspaceMemberContract,
  operation: addAdminWorkspaceMember.operation,
  useCase: addAdminWorkspaceMember,
  errorPolicy: adminErrorPolicy('Failed to add workspace member'),
  mapInput: ({ params, body }) => ({
    workspaceId: params.id,
    userId: body.userId,
    permissions: body.permissions,
  }),
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1DeleteWorkspaceMemberContract,
  operation: removeAdminWorkspaceMemberByUser.operation,
  useCase: removeAdminWorkspaceMemberByUser,
  errorPolicy: adminErrorPolicy('Failed to remove workspace member'),
  mapInput: ({ params, query }) => ({ workspaceId: params.id, userId: query.userId }),
})
