import {
  v2MeetingTranscriptCursorKeysSchema,
  v2ReadMeetingTranscriptContract,
} from '@/lib/api/contracts/v2/meetings'
import { cursorRoute, cursorScopeKey, UNREADABLE_CURSOR_MESSAGE } from '@/lib/api/cursor-binding'
import {
  defineV2JsonRoute,
  v2ApiKeyAuth,
  v2OrchestrationErrorPolicy,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { readMeetingTranscript } from '@/lib/meetings/application/use-cases'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** A transcript has one order, so its cursor is always stamped with the same sort. */
const ORDER = ['lineNumber', 'asc'] as const

function readLineCursor(cursor: string | undefined, scope: string): number | undefined {
  const keys = readSortedCursor(cursor, ...ORDER, scope)
  if (!keys) return undefined
  const parsed = v2MeetingTranscriptCursorKeysSchema.safeParse(keys)
  if (!parsed.success) throw new OrchestrationError('validation', UNREADABLE_CURSOR_MESSAGE)
  return parsed.data[0]
}

/** GET /api/v2/organizations/{organizationId}/meetings/{meetingId}/transcript — Read a transcript. */
export const GET = defineV2JsonRoute({
  contract: v2ReadMeetingTranscriptContract,
  operation: meetingOperations.readTranscript,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...params,
    limit: query.limit,
    afterSeq: readLineCursor(
      query.cursor,
      cursorScopeKey(cursorRoute(v2ReadMeetingTranscriptContract, params))
    ),
  }),
  useCase: readMeetingTranscript,
  present: ({ lines, nextAfterSeq }, { params }) => ({
    data: lines.map((line) => ({
      lineNumber: line.seq,
      kind: line.kind,
      source: line.track === 'me' ? ('owner_microphone' as const) : line.track,
      speakerLabel: line.speakerLabel,
      speakerName: line.speakerName,
      text: line.text,
      startMs: line.startMs,
      endMs: line.endMs,
    })),
    nextCursor: writeSortedCursor(
      nextAfterSeq === null ? null : [nextAfterSeq],
      ...ORDER,
      cursorScopeKey(cursorRoute(v2ReadMeetingTranscriptContract, params))
    ),
  }),
})
