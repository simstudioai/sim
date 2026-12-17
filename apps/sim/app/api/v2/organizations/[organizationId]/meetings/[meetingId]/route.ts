import { v2GetMeetingContract } from '@/lib/api/contracts/v2/meetings'
import {
  defineV2JsonRoute,
  v2ApiKeyAuth,
  v2OrchestrationErrorPolicy,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { getMeeting } from '@/lib/meetings/application/use-cases'

/** GET /api/v2/organizations/{organizationId}/meetings/{meetingId} — Get a meeting. */
export const GET = defineV2JsonRoute({
  contract: v2GetMeetingContract,
  operation: meetingOperations.get,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrchestrationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getMeeting,
  present: (meeting) => ({
    data: {
      id: meeting.id,
      title: meeting.title,
      status: meeting.status,
      startedAt: meeting.startedAt.toISOString(),
      endedAt: meeting.endedAt?.toISOString() ?? null,
      timezone: meeting.timeZone,
      owner: { id: meeting.ownerUserId, name: meeting.ownerName },
      attendees: meeting.attendees.map(({ email, name }) => ({ email, name })),
      gist: meeting.gist,
      summary: meeting.body,
      notes: meeting.notes,
      transcriptAvailable: meeting.transcriptUnavailable === null,
      transcriptUnavailableReason: meeting.transcriptUnavailable,
      transcriptEndsAtMs: meeting.transcriptUnavailable ? null : meeting.transcriptFullAtMs,
    },
  }),
})
