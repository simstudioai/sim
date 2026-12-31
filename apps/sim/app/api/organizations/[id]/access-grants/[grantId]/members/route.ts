import { accessGrantOperations } from '@/lib/access-grants/application/operations'
import {
  addAccessGrantMembers,
  listAccessGrantMembers,
} from '@/lib/access-grants/application/use-cases'
import {
  addAccessGrantMembersContract,
  listAccessGrantMembersContract,
} from '@/lib/api/contracts/access-grants'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  presentAccessGrantDetail,
  readAccessGrantPeople,
} from '@/lib/api/server/access-grant-presenters'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  internalAccessGrantReadLimit,
  internalAccessGrantWriteLimit,
} from '@/lib/api/server/routes/access-grants'
import { internalPermissionGroupErrorPolicy } from '@/lib/api/server/routes/permission-groups'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** People are listed by email, as the grant detail lists its first ones. */
const MEMBER_SORT_BY = 'email'
const MEMBER_SORT_ORDER = 'asc'

/** Without a `limit`, a page holds this many people, so a large grant is never read whole. */
const DEFAULT_MEMBER_PAGE_SIZE = 100

/** A cursor resumes only the grant and search it was minted under. */
function cursorScope(params: { id: string; grantId: string }, search: string | undefined) {
  return cursorScopeKey(cursorRoute(listAccessGrantMembersContract, params), { search })
}

export const GET = defineInternalJsonRoute({
  contract: listAccessGrantMembersContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.read,
  rateLimit: internalAccessGrantReadLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    search: query.search || undefined,
    limit: query.limit ?? DEFAULT_MEMBER_PAGE_SIZE,
    cursorKeys: readSortedCursor(
      query.cursor,
      MEMBER_SORT_BY,
      MEMBER_SORT_ORDER,
      cursorScope(params, query.search || undefined)
    ),
  }),
  useCase: listAccessGrantMembers,
  present: ({ data, nextCursorKeys }, { input }) => ({
    members: data.map((person) => ({
      ...person,
      endsAt: person.endsAt?.toISOString() ?? null,
      createdAt: person.createdAt.toISOString(),
    })),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      MEMBER_SORT_BY,
      MEMBER_SORT_ORDER,
      cursorScope({ id: input.organizationId, grantId: input.grantId }, input.search)
    ),
  }),
})

export const POST = defineInternalJsonRoute({
  contract: addAccessGrantMembersContract,
  auth: internalSessionAuth,
  operation: accessGrantOperations.addMembers,
  rateLimit: internalAccessGrantWriteLimit,
  errorPolicy: internalPermissionGroupErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    grantId: params.grantId,
    members: readAccessGrantPeople(body.members),
  }),
  useCase: addAccessGrantMembers,
  present: ({ grant, added }) => ({
    grant: presentAccessGrantDetail(grant),
    addedUserIds: added,
  }),
})
