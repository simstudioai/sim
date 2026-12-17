import { listGleanImportAdoptionMembersContract } from '@/lib/api/contracts/glean-import'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  gleanImportReadRoutePolicy,
  presentAdoptionMember,
} from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listGleanImportAdoptionMembers } from '@/lib/glean/import/application/admin'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

const SORT = ['name', 'asc'] as const

function cursorScope(id: string, state: string | undefined) {
  return cursorScopeKey(cursorRoute(listGleanImportAdoptionMembersContract, { id }), { state })
}

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: listGleanImportAdoptionMembersContract,
  operation: listGleanImportAdoptionMembers.operation,
  useCase: listGleanImportAdoptionMembers,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    state: query.state,
    cursorKeys: readSortedCursor(query.cursor, ...SORT, cursorScope(params.id, query.state)),
  }),
  present: ({ data, nextCursorKeys }, { input }) => ({
    members: data.map(presentAdoptionMember),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      ...SORT,
      cursorScope(input.organizationId, input.state)
    ),
  }),
})
