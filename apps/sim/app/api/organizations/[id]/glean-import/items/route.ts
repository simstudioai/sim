import { listGleanImportItemsContract } from '@/lib/api/contracts/glean-import'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { gleanImportReadRoutePolicy, presentItem } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listGleanImportItems } from '@/lib/glean/import/application/person'
import type { GleanItemsQuery } from '@/lib/glean/import/listing'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

const SORT = ['sortAt', 'desc'] as const

function cursorScope(id: string, { section, filter, search }: GleanItemsQuery) {
  return cursorScopeKey(cursorRoute(listGleanImportItemsContract, { id }), {
    section,
    filter,
    search,
  })
}

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: listGleanImportItemsContract,
  operation: listGleanImportItems.operation,
  useCase: listGleanImportItems,
  mapInput: ({ params, query: { cursor, ...query } }) => ({
    organizationId: params.id,
    ...query,
    cursorKeys: readSortedCursor(cursor, ...SORT, cursorScope(params.id, query)),
  }),
  present: ({ data, nextCursorKeys }, { input }) => ({
    items: data.map(presentItem),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      ...SORT,
      cursorScope(input.organizationId, input)
    ),
  }),
})
