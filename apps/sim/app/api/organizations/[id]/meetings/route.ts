import { listMeetingsContract, startMeetingContract } from '@/lib/api/contracts/meetings'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  meetingReadRoutePolicy,
  meetingStartRoutePolicy,
  presentRecording,
} from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listMeetings, startMeeting } from '@/lib/meetings/application/use-cases'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/**
 * Recently deleted pages by when each meeting was deleted; its own sort label makes a cursor saved
 * when that view paged by start time fail, not resume on the wrong column and skip meetings.
 */
function cursorSort(view: string) {
  return view === 'deleted' ? 'deletedAt' : 'startedAt'
}

function cursorScope(id: string, view: string, search: string | undefined) {
  return cursorScopeKey(cursorRoute(listMeetingsContract, { id }), { view, search })
}

export const GET = defineInternalJsonRoute({
  ...meetingReadRoutePolicy,
  contract: listMeetingsContract,
  operation: listMeetings.operation,
  useCase: listMeetings,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    view: query.view,
    search: query.search || undefined,
    cursorKeys: readSortedCursor(
      query.cursor,
      cursorSort(query.view),
      'desc',
      cursorScope(params.id, query.view, query.search || undefined)
    ),
  }),
  present: ({ data, nextCursorKeys }, { input }) => ({
    meetings: data.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      deletedAt: row.deletedAt?.toISOString() ?? null,
      gist: row.gist,
      owner: { id: row.ownerId, name: row.ownerName },
    })),
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      cursorSort(input.view),
      'desc',
      cursorScope(input.organizationId, input.view, input.search)
    ),
  }),
})

export const POST = defineInternalJsonRoute({
  ...meetingStartRoutePolicy,
  contract: startMeetingContract,
  operation: startMeeting.operation,
  useCase: startMeeting,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  present: presentRecording,
})
