import { listMeetingCalendarEventsContract } from '@/lib/api/contracts/meeting-calendar'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listMeetingCalendarEvents } from '@/lib/meetings/application/calendar'

export const GET = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: listMeetingCalendarEventsContract,
  operation: listMeetingCalendarEvents.operation,
  useCase: listMeetingCalendarEvents,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
  present: ({ calendars, events }) => ({
    calendars,
    events: events.map(({ provider, calendarId, eventId, account, title, startsAt, endsAt }) => ({
      provider,
      calendarId,
      eventId,
      account,
      title: title ?? null,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    })),
  }),
})
