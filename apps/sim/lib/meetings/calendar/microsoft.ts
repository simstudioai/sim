import { z } from 'zod'
import { isMicrosoftGraphUrl, microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { calendarReader, EVENTS_PER_PAGE, readPages } from '@/lib/meetings/calendar/http'
import {
  calendarEvent,
  calendarIdentifier,
  type CalendarSource,
  type CalendarWindow,
} from '@/lib/meetings/calendar/source'

const calendarSchema = z.object({
  id: calendarIdentifier,
  owner: z.object({ address: z.string().nullish() }).nullish(),
})
const pageSchema = z.object({
  value: z.array(z.unknown()),
  '@odata.nextLink': z.string().optional(),
})
const personSchema = z
  .object({ name: z.string().nullish(), address: z.string().nullish() })
  .nullish()
const timeSchema = z.object({ dateTime: z.string() })
const eventSchema = z.object({
  id: calendarIdentifier,
  iCalUId: calendarIdentifier.optional().catch(undefined),
  seriesMasterId: calendarIdentifier.nullish(),
  subject: z.string().nullish(),
  body: z.object({ content: z.string().nullish() }).nullish(),
  start: timeSchema,
  end: timeSchema,
  isAllDay: z.boolean().nullish(),
  isCancelled: z.boolean().nullish(),
  responseStatus: z.object({ response: z.string().nullish() }).nullish(),
  organizer: z.object({ emailAddress: personSchema }).nullish(),
  attendees: z
    .array(z.object({ type: z.string().nullish(), emailAddress: personSchema }))
    .nullish(),
  locations: z.array(z.object({ locationEmailAddress: z.string().nullish() })).nullish(),
})
const EVENT_FIELDS = Object.keys(eventSchema.shape).join(',')

/** Times in UTC and invites as plain text, instead of the HTML Graph sends by default. */
const PREFERENCES = 'outlook.timezone="UTC", outlook.body-content-type="text"'

function eventsUrl({ from, to }: CalendarWindow): string {
  const query = new URLSearchParams({
    startDateTime: from.toISOString(),
    endDateTime: to.toISOString(),
    $select: EVENT_FIELDS,
    $orderby: 'start/dateTime',
    $top: String(EVENTS_PER_PAGE),
  })
  return microsoftGraphUrl(`/v1.0/me/calendarView?${query}`)
}

function parseEvent(item: unknown, calendar: z.output<typeof calendarSchema>) {
  const { data: event } = eventSchema.safeParse(item)
  if (!event || event.isCancelled || event.isAllDay) return null
  const response = event.responseStatus?.response
  if (response === 'declined') return null
  // A room typed in among the people is one of them, but is also where the event takes place.
  const rooms = new Set(
    (event.locations ?? []).flatMap(({ locationEmailAddress }) =>
      locationEmailAddress ? [locationEmailAddress.toLowerCase()] : []
    )
  )
  const people = (event.attendees ?? []).filter(
    ({ type, emailAddress }) =>
      type !== 'resource' && !rooms.has(emailAddress?.address?.toLowerCase() ?? '')
  )
  // Graph names the organizer apart from the people they invited, if any.
  const organizer = people.length > 0 ? event.organizer?.emailAddress : null
  return calendarEvent({
    calendarId: calendar.id,
    eventId: event.id,
    iCalUid: event.iCalUId,
    recurringEventId: event.seriesMasterId ?? undefined,
    title: event.subject,
    description: event.body?.content,
    start: event.start.dateTime,
    end: event.end.dateTime,
    attendees: [
      { email: organizer?.address, name: organizer?.name, isOrganizer: true },
      ...people.map(({ emailAddress }) => ({
        email: emailAddress?.address,
        name: emailAddress?.name,
        isOrganizer: false,
      })),
    ],
    isAccepted: response === 'organizer' || response === 'accepted',
    ownAddress: calendar.owner?.address,
  })
}

/** @see https://learn.microsoft.com/en-us/graph/api/user-list-calendarview */
export const microsoftCalendar = (accessToken: string): CalendarSource => ({
  async listEvents(window) {
    const read = calendarReader(accessToken, {
      headers: { Prefer: PREFERENCES },
      lacksConsent: () => true,
    })
    const [calendar, items] = await Promise.all([
      read(microsoftGraphUrl('/v1.0/me/calendar?$select=id,owner'), calendarSchema),
      readPages(eventsUrl(window), async (url) => {
        const page = await read(url, pageSchema)
        const next = page['@odata.nextLink']
        // The token goes nowhere but Graph, whatever the link says.
        return { items: page.value, next: next && isMicrosoftGraphUrl(next) ? next : undefined }
      }),
    ])
    return items.flatMap((item) => parseEvent(item, calendar) ?? [])
  },
})
