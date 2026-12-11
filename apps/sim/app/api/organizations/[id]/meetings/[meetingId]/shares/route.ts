import { listMeetingSharesContract, shareMeetingContract } from '@/lib/api/contracts/meeting-shares'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listMeetingShares, shareMeeting } from '@/lib/meetings/application/shares'

export const GET = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: listMeetingSharesContract,
  operation: listMeetingShares.operation,
  useCase: listMeetingShares,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
})

export const POST = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: shareMeetingContract,
  operation: shareMeeting.operation,
  useCase: shareMeeting,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    userIds: body.userIds,
  }),
  present: ({ people, emailFailedFor }) => ({ people, emailFailedFor }),
})
