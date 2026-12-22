import { jsonResponse } from '@sim/testing/helpers/http'
import { pickBy } from 'es-toolkit'

/**
 * Google Calendar and Microsoft Graph as their documentation says they answer, for the endpoints
 * that list a person's primary calendar.
 *
 * @see https://developers.google.com/workspace/calendar/api/v3/reference/events
 * @see https://learn.microsoft.com/en-us/graph/api/user-list-calendarview
 */

interface FakePerson {
  email: string
  name?: string
  organizer?: boolean
  /** A room, or one typed in among the people, which Outlook then sends as one of them. */
  room?: boolean | 'typed'
}

/** An event in neither provider's shape, for either to send in its own. */
export interface FakeEvent {
  id: string
  title?: string
  startsAt: Date
  minutes?: number
  iCalUid?: string
  seriesId?: string
  description?: string
  people?: FakePerson[]
  /** What the calendar's owner answered. */
  answer?: 'accepted' | 'declined' | 'tentative'
  cancelled?: boolean
  allDay?: boolean
}

/** The address Outlook names the owner of every fake calendar by. */
export const OUTLOOK_OWNER = 'owner@outlook.test'

export interface FakeCalendar {
  id: string
  events: FakeEvent[]
  /** Answers every request in place of the calendar. */
  refuse?: () => Response | Promise<Response>
  /** Where Microsoft says the next page is, in place of its own. */
  nextLink?: string
  /** Holds each answer back until it resolves. */
  wait?: () => Promise<unknown>
}

const endOf = ({ startsAt, minutes = 30 }: FakeEvent) =>
  new Date(startsAt.getTime() + minutes * 60_000)

const inWindow = (event: FakeEvent, from: string | null, to: string | null) =>
  Boolean(from && to) && endOf(event) > new Date(from ?? '') && event.startsAt < new Date(to ?? '')

const unauthenticated = {
  google: () =>
    jsonResponse(
      {
        error: {
          code: 401,
          message: 'Request had invalid authentication credentials.',
          errors: [{ message: 'Invalid Credentials', domain: 'global', reason: 'authError' }],
          status: 'UNAUTHENTICATED',
        },
      },
      401
    ),
  microsoft: () =>
    jsonResponse(
      { error: { code: 'InvalidAuthenticationToken', message: 'Lifetime validation failed.' } },
      401
    ),
}

export const googleRefusal = (reason: string) => () =>
  jsonResponse(
    {
      error: {
        code: 403,
        message: 'Refused',
        errors: [{ message: 'Refused', domain: 'global', reason }],
      },
    },
    403
  )

function googleEvent(event: FakeEvent, calendarId: string) {
  const date = event.startsAt.toISOString().slice(0, 10)
  const time = (at: Date) =>
    event.allDay
      ? { date }
      : { dateTime: at.toISOString().replace('.000Z', 'Z'), timeZone: 'America/Los_Angeles' }
  const people: FakePerson[] = event.people ?? []
  const answered = event.answer
    ? [{ email: calendarId, self: true, responseStatus: event.answer }]
    : []
  return {
    kind: 'calendar#event',
    etag: '"3331"',
    id: event.id,
    status: event.cancelled ? 'cancelled' : 'confirmed',
    htmlLink: 'https://www.google.com/calendar/event?eid=x',
    created: '2026-12-01T00:00:00.000Z',
    updated: '2026-12-01T00:00:00.000Z',
    ...(event.title === undefined ? {} : { summary: event.title }),
    ...(event.description === undefined ? {} : { description: event.description }),
    creator: { email: calendarId, self: true },
    organizer: people.some(({ organizer }) => organizer)
      ? { email: people.find(({ organizer }) => organizer)?.email }
      : { email: calendarId, self: true },
    start: time(event.startsAt),
    end: time(endOf(event)),
    ...(event.seriesId
      ? { recurringEventId: event.seriesId, originalStartTime: time(event.startsAt) }
      : {}),
    iCalUID: event.iCalUid ?? `${event.id}@google.com`,
    sequence: 0,
    ...(people.length + answered.length > 0
      ? {
          attendees: [
            ...answered,
            ...people.map(({ email, name, organizer, room }) => ({
              email,
              ...(name === undefined ? {} : { displayName: name }),
              ...(organizer ? { organizer: true } : {}),
              ...(room ? { resource: true } : {}),
              responseStatus: 'needsAction',
            })),
          ],
        }
      : {}),
    eventType: 'default',
  }
}

function microsoftEvent(event: FakeEvent) {
  const time = (at: Date) => ({ dateTime: at.toISOString().replace('Z', '0000'), timeZone: 'UTC' })
  const people = event.people ?? []
  const organizer = people.find((person) => person.organizer)
  const address = ({ email, name }: FakePerson) => ({ name: name ?? email, address: email })
  return {
    '@odata.etag': 'W/"x"',
    id: event.id,
    subject: event.title ?? '',
    isAllDay: event.allDay ?? false,
    isCancelled: event.cancelled ?? false,
    seriesMasterId: event.seriesId ?? null,
    // Each occurrence of a series has one of its own, which no other calendar knows.
    iCalUId: event.seriesId
      ? `040000008200E00074C5B7101A82E008${event.id}${event.startsAt.getTime()}`
      : (event.iCalUid ?? `040000008200E00074C5B7101A82E008${event.id}`),
    responseStatus: {
      response:
        event.answer === 'tentative'
          ? 'tentativelyAccepted'
          : (event.answer ?? (organizer ? 'notResponded' : 'organizer')),
      time: '0001-01-01T00:00:00Z',
    },
    body: { contentType: 'text', content: event.description ?? '' },
    start: time(event.startsAt),
    end: time(endOf(event)),
    organizer: { emailAddress: address(organizer ?? { email: OUTLOOK_OWNER }) },
    locations: people
      .filter(({ room }) => room)
      .map(({ email, name }) => ({
        displayName: name ?? email,
        locationType: 'conferenceRoom',
        locationEmailAddress: email,
      })),
    attendees: people
      .filter((person) => !person.organizer)
      .map((person) => ({
        type: person.room === true ? 'resource' : 'required',
        status: { response: 'none', time: '0001-01-01T00:00:00Z' },
        emailAddress: address(person),
      })),
  }
}

/** Both providers, each with the calendars of the access tokens put into it. */
export function fakeCalendarProviders() {
  const google = new Map<string, FakeCalendar>()
  const microsoft = new Map<string, FakeCalendar>()

  function answerGoogle(url: URL, calendar: FakeCalendar): Response {
    if (!url.searchParams.get('fields')) return jsonResponse({ error: { code: 400 } }, 400)
    if (url.pathname === '/calendar/v3/calendars/primary') return jsonResponse({ id: calendar.id })
    if (url.pathname !== '/calendar/v3/calendars/primary/events')
      return jsonResponse({ error: { code: 404, errors: [{ reason: 'notFound' }] } }, 404)
    const query = url.searchParams
    if (query.get('eventTypes') !== 'default') return jsonResponse({ error: { code: 400 } }, 400)
    const found = calendar.events.filter(
      (event) =>
        inWindow(event, query.get('timeMin'), query.get('timeMax')) &&
        // Unexpanded, a series is one event at the time of its first occurrence.
        (!event.seriesId || query.get('singleEvents') === 'true')
    )
    // Google sends only the fields it is asked for.
    const asked = new Set(query.get('fields')?.match(/\w+/g))
    const isAsked = (_value: unknown, field: string) => asked.has(field)
    const start = Number(query.get('pageToken') ?? 0)
    const end = start + Number(query.get('maxResults') ?? 250)
    return jsonResponse({
      kind: 'calendar#events',
      summary: calendar.id,
      timeZone: 'America/Los_Angeles',
      items: found.slice(start, end).map((event) => {
        const { attendees, ...rest } = googleEvent(event, calendar.id)
        return pickBy(
          { ...rest, attendees: attendees?.map((one) => pickBy(one, isAsked)) },
          isAsked
        )
      }),
      ...(end < found.length ? { nextPageToken: String(end) } : {}),
    })
  }

  function answerMicrosoft(url: URL, calendar: FakeCalendar): Response {
    if (url.pathname === '/v1.0/me/calendar')
      return jsonResponse({ id: calendar.id, owner: { name: 'Owner', address: OUTLOOK_OWNER } })
    if (url.pathname !== '/v1.0/me/calendarView')
      return jsonResponse({ error: { code: 'ErrorItemNotFound', message: 'Not found' } }, 404)
    const query = url.searchParams
    const found = calendar.events.filter((event) =>
      inWindow(event, query.get('startDateTime'), query.get('endDateTime'))
    )
    const start = Number(query.get('$skip') ?? 0)
    const end = start + Number(query.get('$top') ?? 10)
    const next = new URL(url)
    next.searchParams.set('$skip', String(end))
    return jsonResponse({
      value: found.slice(start, end).map((event) => microsoftEvent(event)),
      ...(calendar.nextLink || end < found.length
        ? { '@odata.nextLink': calendar.nextLink ?? next.href }
        : {}),
    })
  }

  return {
    google,
    microsoft,
    async respond(request: Request): Promise<Response> {
      const url = new URL(request.url)
      const token = request.headers.get('authorization')?.replace('Bearer ', '') ?? ''
      const provider =
        url.origin === 'https://www.googleapis.com'
          ? 'google'
          : url.origin === 'https://graph.microsoft.com'
            ? 'microsoft'
            : null
      if (!provider || request.method !== 'GET')
        throw new Error(`Unexpected request: ${request.method} ${request.url}`)
      const calendar = (provider === 'google' ? google : microsoft).get(token)
      if (!calendar) return unauthenticated[provider]()
      await calendar.wait?.()
      if (calendar.refuse) return calendar.refuse()
      return provider === 'google' ? answerGoogle(url, calendar) : answerMicrosoft(url, calendar)
    },
  }
}
