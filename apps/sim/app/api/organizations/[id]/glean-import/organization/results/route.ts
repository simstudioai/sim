import { listGleanOrganizationResultsContract } from '@/lib/api/contracts/glean-import'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { gleanImportReadRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listGleanOrganizationResults } from '@/lib/glean/import/application/organization'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

const SORT = ['sortAt', 'desc'] as const

/** One section for now, which is all that the use case reads. */
const cursorScope = (id: string) =>
  cursorScopeKey(cursorRoute(listGleanOrganizationResultsContract, { id }), { section: 'go_link' })

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: listGleanOrganizationResultsContract,
  operation: listGleanOrganizationResults.operation,
  useCase: listGleanOrganizationResults,
  mapInput: ({ params, query: { cursor, limit } }) => ({
    organizationId: params.id,
    cursorKeys: readSortedCursor(cursor, ...SORT, cursorScope(params.id)),
    limit,
  }),
  present: ({ links, nextCursorKeys }, { input }) => ({
    items: links,
    nextCursor: writeSortedCursor(nextCursorKeys, ...SORT, cursorScope(input.organizationId)),
  }),
})
