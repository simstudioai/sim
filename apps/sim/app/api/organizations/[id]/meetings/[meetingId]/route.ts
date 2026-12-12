import {
  deleteMeetingContract,
  getMeetingContract,
  updateMeetingContract,
} from '@/lib/api/contracts/meetings'
import {
  meetingReadRoutePolicy,
  meetingRoutePolicy,
  presentMeeting,
} from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { deleteMeeting, getMeeting, renameMeeting } from '@/lib/meetings/application/use-cases'

export const GET = defineInternalJsonRoute({
  ...meetingReadRoutePolicy,
  contract: getMeetingContract,
  operation: getMeeting.operation,
  useCase: getMeeting,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
  present: presentMeeting,
})

export const PATCH = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: updateMeetingContract,
  operation: renameMeeting.operation,
  useCase: renameMeeting,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    title: body.title,
  }),
  present: presentMeeting,
})

export const DELETE = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: deleteMeetingContract,
  operation: deleteMeeting.operation,
  useCase: deleteMeeting,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
  present: () => ({ success: true as const }),
})
