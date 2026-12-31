import { stopMeetingContract } from '@/lib/api/contracts/meetings'
import { meetingRecorderRoutePolicy, presentRecording } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { stopMeeting } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetingRecorderRoutePolicy,
  contract: stopMeetingContract,
  operation: stopMeeting.operation,
  useCase: stopMeeting,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    ...body,
  }),
  present: (stopped) => ({
    ...presentRecording(stopped),
    resumable: stopped.resumable,
    ...(stopped.uploads && { audio: { uploads: stopped.uploads } }),
  }),
})
