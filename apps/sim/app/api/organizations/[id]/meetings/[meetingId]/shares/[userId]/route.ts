import { unshareMeetingContract } from '@/lib/api/contracts/meeting-shares'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { unshareMeeting } from '@/lib/meetings/application/shares'

export const DELETE = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: unshareMeetingContract,
  operation: unshareMeeting.operation,
  useCase: unshareMeeting,
  mapInput: ({ params }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    userId: params.userId,
  }),
  present: () => ({ success: true as const }),
})
