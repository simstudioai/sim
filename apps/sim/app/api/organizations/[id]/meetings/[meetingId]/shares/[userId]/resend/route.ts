import { resendMeetingShareEmailContract } from '@/lib/api/contracts/meeting-shares'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { resendMeetingShareEmail } from '@/lib/meetings/application/shares'

export const POST = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: resendMeetingShareEmailContract,
  operation: resendMeetingShareEmail.operation,
  useCase: resendMeetingShareEmail,
  mapInput: ({ params }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    userId: params.userId,
  }),
})
