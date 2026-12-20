import { v2ListMeetingsContract } from '@/lib/api/contracts/v2/meetings'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineV2JsonRoute,
  v2ApiKeyAuth,
  v2OrchestrationErrorPolicy,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { listMeetings } from '@/lib/meetings/application/use-cases'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** GET /api/v2/organizations/{organizationId}/meetings — List the caller's meetings. */
export const GET = defineV2JsonRoute({
  contract: v2ListMeetingsContract,
  operation: meetingOperations.list,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...params,
    view: query.view,
    sortOrder: query.sortOrder,
    limit: query.limit,
    cursorKeys: readSortedCursor(
      query.cursor,
      query.sortBy,
      query.sortOrder,
      cursorScopeKey(cursorRoute(v2ListMeetingsContract, params), { view: query.view })
    ),
  }),
  useCase: listMeetings,
  present: ({ data, nextCursorKeys }, { params, query }) => ({
    data: data.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      owner: { id: row.ownerId, name: row.ownerName },
      gist: row.gist,
    })),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      query.sortBy,
      query.sortOrder,
      cursorScopeKey(cursorRoute(v2ListMeetingsContract, params), { view: query.view })
    ),
  }),
})
