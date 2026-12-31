import {
  linkMeetingCalendarEventContract,
  unlinkMeetingCalendarEventContract,
} from '@/lib/api/contracts/meeting-calendar'
import { meetingRoutePolicy, presentMeeting } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import {
  linkMeetingCalendarEvent,
  unlinkMeetingCalendarEvent,
} from '@/lib/meetings/application/calendar'

export const PUT = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: linkMeetingCalendarEventContract,
  operation: linkMeetingCalendarEvent.operation,
  useCase: linkMeetingCalendarEvent,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    meetingId: params.meetingId,
    ...body,
  }),
  present: presentMeeting,
})

export const DELETE = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: unlinkMeetingCalendarEventContract,
  operation: unlinkMeetingCalendarEvent.operation,
  useCase: unlinkMeetingCalendarEvent,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
  present: presentMeeting,
})
