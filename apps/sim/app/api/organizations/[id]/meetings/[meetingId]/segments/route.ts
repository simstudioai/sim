import { appendMeetingLinesContract } from '@/lib/api/contracts/meetings'
import { meetingRecorderRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { appendMeetingLines } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetingRecorderRoutePolicy,
  contract: appendMeetingLinesContract,
  operation: appendMeetingLines.operation,
  useCase: appendMeetingLines,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    lines: body.lines,
  }),
})
