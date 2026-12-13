import { restoreMeetingContract } from '@/lib/api/contracts/meetings'
import { meetingRoutePolicy, presentMeeting } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { restoreMeeting } from '@/lib/meetings/application/use-cases'

export const POST = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: restoreMeetingContract,
  operation: restoreMeeting.operation,
  useCase: restoreMeeting,
  mapInput: ({ params }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
  }),
  present: presentMeeting,
})
