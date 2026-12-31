import { resumeMeetingContract } from '@/lib/api/contracts/meetings'
import { meetingRecorderRoutePolicy, presentRecording } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { resumeMeeting } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetingRecorderRoutePolicy,
  contract: resumeMeetingContract,
  operation: resumeMeeting.operation,
  useCase: resumeMeeting,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    ...body,
  }),
  present: (resumed) => ({
    ...presentRecording(resumed),
    nextSeq: resumed.nextSeq,
    nextSpeaker: resumed.nextSpeaker,
  }),
})
