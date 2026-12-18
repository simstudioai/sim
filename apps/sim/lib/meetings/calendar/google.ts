import { z } from 'zod'
import { calendarReader, EVENTS_PER_PAGE, readPages } from '@/lib/meetings/calendar/http'
import {
  type CalendarSource,
  type CalendarWindow,
  calendarEvent,
  calendarIdentifier,
} from '@/lib/meetings/calendar/source'
import { readGoogleErrorDetails } from '@/connectors/google-workspace/api-errors'

const PRIMARY_CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary'
const CONSENT_REASONS = new Set(['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'])

const calendarSchema = z.object({ id: calendarIdentifier })
const pageSchema = z.object({
  items: z.array(z.unknown()).default([]),
  nextPageToken: z.string().optional(),
})
const timeSchema = z.object({ dateTime: z.string().optional() })
const eventSchema = z.object({
  id: calendarIdentifier,
  status: z.string().optional(),
  iCalUID: calendarIdentifier.optional().catch(undefined),
  recurringEventId: calendarIdentifier.optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  start: timeSchema,
  end: timeSchema,
  organizer: z.object({ self: z.boolean().optional() }).optional(),
  attendees: z
    .array(
      z.object({
        email: z.string().optional(),
        displayName: z.string().optional(),
        organizer: z.boolean().optional(),
        self: z.boolean().optional(),
        resource: z.boolean().optional(),
        responseStatus: z.string().optional(),
      })
    )
    .default([]),
})

function eventsUrl({ from, to }: CalendarWindow, pageToken?: string): string {
  const query = new URLSearchParams({
    timeMin: from.toISOString(),
    timeMax: to.toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    // Leaves out focus time, working locations, birthdays and the like.
    eventTypes: 'default',
    maxResults: String(EVENTS_PER_PAGE),
    fields:
      'nextPageToken,items(id,status,iCalUID,recurringEventId,summary,description,start,end,organizer(self),attendees(email,displayName,organizer,self,resource,responseStatus))',
    ...(pageToken ? { pageToken } : {}),
  })
  return `${PRIMARY_CALENDAR}/events?${query}`
}

function parseEvent(item: unknown, calendarId: string) {
  const { data: event } = eventSchema.safeParse(item)
  if (!event || event.status === 'cancelled') return null
  // An all-day event has a date instead.
  if (!event.start.dateTime || !event.end.dateTime) return null
  const own = event.attendees.find(({ self }) => self)
  if (own?.responseStatus === 'declined') return null
  return calendarEvent({
    calendarId,
    eventId: event.id,
    iCalUid: event.iCalUID,
    recurringEventId: event.recurringEventId,
    title: event.summary,
    description: event.description,
    start: event.start.dateTime,
    end: event.end.dateTime,
    attendees: event.attendees
      .filter(({ resource }) => !resource)
      .map(({ email, displayName, organizer }) => ({
        email,
        name: displayName,
        isOrganizer: organizer === true,
      })),
    // Google answers yes for an organizer it lists among the people invited.
    isAccepted: event.organizer?.self === true || own?.responseStatus === 'accepted',
    ownAddress: own?.email,
  })
}

/** @see https://developers.google.com/workspace/calendar/api/v3/reference/events/list */
export const googleCalendar = (accessToken: string): CalendarSource => ({
  async listEvents(window) {
    const read = calendarReader(accessToken, {
      lacksConsent: async (response) =>
        (await readGoogleErrorDetails(response)).reasons.some((reason) =>
          CONSENT_REASONS.has(reason)
        ),
    })
    const [calendar, items] = await Promise.all([
      read(`${PRIMARY_CALENDAR}?fields=id`, calendarSchema),
      readPages(eventsUrl(window), async (url) => {
        const page = await read(url, pageSchema)
        return {
          items: page.items,
          next: page.nextPageToken && eventsUrl(window, page.nextPageToken),
        }
      }),
    ])
    return items.flatMap((item) => parseEvent(item, calendar.id) ?? [])
  },
})
