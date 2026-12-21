import { reportMeetingAudioContract } from '@/lib/api/contracts/meetings'
import { meetingRecorderRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { reportMeetingAudio } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetingRecorderRoutePolicy,
  contract: reportMeetingAudioContract,
  operation: reportMeetingAudio.operation,
  useCase: reportMeetingAudio,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    ...body,
  }),
  present: (result) => result,
})
