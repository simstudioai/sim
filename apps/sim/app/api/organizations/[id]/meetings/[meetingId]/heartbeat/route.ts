import { meetingHeartbeatContract } from '@/lib/api/contracts/meetings'
import { meetingRecorderRoutePolicy, presentRecording } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { recordMeetingHeartbeat } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetingRecorderRoutePolicy,
  contract: meetingHeartbeatContract,
  operation: recordMeetingHeartbeat.operation,
  useCase: recordMeetingHeartbeat,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    ...body,
  }),
  present: presentRecording,
})
