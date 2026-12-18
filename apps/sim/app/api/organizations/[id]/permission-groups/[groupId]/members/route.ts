import {
  addPermissionGroupMemberContract,
  listPermissionGroupMembersContract,
  removePermissionGroupMemberContract,
} from '@/lib/api/contracts/permission-groups'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { presentPermissionGroupMember } from '@/lib/api/server/permission-group-presenters'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'
import { permissionGroupOperations } from '@/lib/permission-groups/application/operations'
import {
  addPermissionGroupMember,
  listPermissionGroupMembers,
  removePermissionGroupMember,
} from '@/lib/permission-groups/application/use-cases'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** Members are listed in the order they were added, the order the group page has always shown. */
const MEMBER_SORT_BY = 'assignedAt'
const MEMBER_SORT_ORDER = 'asc'

/** A cursor resumes only the group and search it was minted under. */
function cursorScope(params: { id: string; groupId: string }, search: string | undefined) {
  return cursorScopeKey(cursorRoute(listPermissionGroupMembersContract, params), { search })
}

export const GET = defineInternalJsonRoute({
  contract: listPermissionGroupMembersContract,
  auth: internalSessionAuth,
  operation: permissionGroupOperations.listMembers,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing permission group settings behavior',
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    groupId: params.groupId,
    search: query.search || undefined,
    limit: query.limit,
    cursorKeys: readSortedCursor(
      query.cursor,
      MEMBER_SORT_BY,
      MEMBER_SORT_ORDER,
      cursorScope(params, query.search || undefined)
    ),
  }),
  useCase: listPermissionGroupMembers,
  present: ({ data, nextCursorKeys }, { input }) => ({
    members: data.map(presentPermissionGroupMember),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      MEMBER_SORT_BY,
      MEMBER_SORT_ORDER,
      cursorScope({ id: input.organizationId, groupId: input.groupId }, input.search)
    ),
  }),
})

export const POST = defineInternalJsonRoute({
  contract: addPermissionGroupMemberContract,
  auth: internalSessionAuth,
  operation: permissionGroupOperations.addMember,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing permission group settings behavior',
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    groupId: params.groupId,
    userId: body.userId,
  }),
  useCase: addPermissionGroupMember,
  present: ({ member }) => ({ member: presentPermissionGroupMember(member) }),
})

export const DELETE = defineInternalJsonRoute({
  contract: removePermissionGroupMemberContract,
  auth: internalSessionAuth,
  operation: permissionGroupOperations.removeMember,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing permission group settings behavior',
  }),
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    groupId: params.groupId,
    memberId: query.memberId,
  }),
  useCase: removePermissionGroupMember,
  present: () => ({ success: true as const }),
})
