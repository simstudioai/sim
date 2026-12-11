import { readMeetingTranscriptContract } from '@/lib/api/contracts/meetings'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { readMeetingTranscript } from '@/lib/meetings/application/use-cases'

export const GET = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: readMeetingTranscriptContract,
  operation: readMeetingTranscript.operation,
  useCase: readMeetingTranscript,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    afterSeq: query.afterSeq,
  }),
})
