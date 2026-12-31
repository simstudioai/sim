import { nameMeetingSpeakerContract } from '@/lib/api/contracts/meetings'
import { meetingRoutePolicy, presentMeeting } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { nameMeetingSpeaker } from '@/lib/meetings/application/use-cases'

export const PUT = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: nameMeetingSpeakerContract,
  operation: nameMeetingSpeaker.operation,
  useCase: nameMeetingSpeaker,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    ...body,
  }),
  present: presentMeeting,
})
