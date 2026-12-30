import { listUpcomingCalendarEventsContract } from '@/lib/api/contracts/meeting-calendar'
import { meetingReadRoutePolicy, presentCalendarEvent } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { listUpcomingCalendarEvents } from '@/lib/meetings/application/calendar'

export const GET = defineInternalJsonRoute({
  ...meetingReadRoutePolicy,
  contract: listUpcomingCalendarEventsContract,
  operation: listUpcomingCalendarEvents.operation,
  useCase: listUpcomingCalendarEvents,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ events, complete }) => ({ events: events.map(presentCalendarEvent), complete }),
})
