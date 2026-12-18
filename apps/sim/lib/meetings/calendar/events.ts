import { sortBy, uniqBy } from 'es-toolkit'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { MeetingActor } from '@/lib/meetings/access'
import { type CalendarReading, readCalendars } from '@/lib/meetings/calendar/accounts'
import type { CalendarEvent, CalendarProvider } from '@/lib/meetings/calendar/source'

/** How long before a meeting began and after it ended its event may lie. */
const AROUND_MS = 12 * 3_600_000
/** As many as someone will look through. */
const EVENTS_SHOWN = 50
/** How far from the start of a recording the event it is of may begin. */
const STARTS_NEAR_MS = 15 * 60_000

/** When a meeting took place. It has no end while it is being recorded. */
export interface MeetingTime {
  startedAt: Date
  endedAt: Date | null
}

/** Names an event on one of the person's calendars. */
export interface CalendarEventReference {
  provider: CalendarProvider
  calendarId: string
  eventId: string
}

type ReadEvent = CalendarEvent & { provider: CalendarProvider; account: string }

export interface NearbyEvents {
  /** Every calendar the person has connected; none when there is nothing to read. */
  calendars: Omit<CalendarReading, 'events'>[]
  events: ReadEvent[]
}

const endOf = ({ endedAt }: MeetingTime) => (endedAt ?? new Date()).getTime()

const windowAround = (meeting: MeetingTime) => ({
  from: new Date(meeting.startedAt.getTime() - AROUND_MS),
  to: new Date(endOf(meeting) + AROUND_MS),
})

function eventsRead(readings: CalendarReading[]): ReadEvent[] {
  const found = readings.flatMap(({ provider, account, events }) =>
    events.map((event) => ({ ...event, provider, account }))
  )
  // An event on two connected calendars is one event. Every occurrence of a series shares its ID.
  return uniqBy(found, (event) =>
    event.iCalUid
      ? `${event.iCalUid} ${event.startsAt.getTime()}`
      : `${event.calendarId} ${event.eventId}`
  )
}

/** The events around a meeting, those it overlaps most first and then the nearest. */
export async function listNearbyEvents(
  actor: MeetingActor,
  meeting: MeetingTime
): Promise<NearbyEvents> {
  const readings = await readCalendars(actor, windowAround(meeting))
  const events = eventsRead(readings)
  const startedAt = meeting.startedAt.getTime()
  const endedAt = endOf(meeting)
  const overlap = ({ startsAt, endsAt }: CalendarEvent) =>
    Math.max(0, Math.min(endsAt.getTime(), endedAt) - Math.max(startsAt.getTime(), startedAt))
  return {
    calendars: readings.map(({ events, ...calendar }) => calendar),
    events: sortBy(events, [
      (event) => -overlap(event),
      ({ startsAt }) => Math.abs(startsAt.getTime() - startedAt),
    ]).slice(0, EVENTS_SHOWN),
  }
}

/** Reads one of those events again from the person's own calendar, trusting only what it says. */
export async function readNearbyEvent(
  actor: MeetingActor,
  meeting: MeetingTime,
  { provider, calendarId, eventId }: CalendarEventReference
): Promise<CalendarEvent> {
  const readings = await readCalendars(actor, windowAround(meeting), [provider])
  const event = readings
    .flatMap(({ events }) => events)
    .find((candidate) => candidate.calendarId === calendarId && candidate.eventId === eventId)
  if (event) return event
  if (readings.some(({ status }) => status === 'unavailable'))
    throw new OrchestrationError('unavailable', "Your calendar can't be reached. Try again.")
  if (readings.some(({ status }) => status === 'reconnect'))
    throw new OrchestrationError('conflict', 'Reconnect your calendar, then try again')
  throw new OrchestrationError('conflict', 'This event is no longer on your calendar')
}

/**
 * The event a recording that starts now is of: one the person organized or accepted, with someone
 * else in it, under way or beginning within 15 minutes either side. Of several, the one that
 * begins nearest; none when two begin as near, or no calendar can be read.
 */
export async function findStartingEvent(
  actor: MeetingActor,
  startedAt: Date
): Promise<ReadEvent | null> {
  const start = startedAt.getTime()
  const readings = await readCalendars(actor, {
    from: new Date(start - STARTS_NEAR_MS),
    to: new Date(start + STARTS_NEAR_MS),
  })
  const distance = ({ startsAt }: CalendarEvent) => Math.abs(startsAt.getTime() - start)
  const candidates = eventsRead(readings).filter(
    (event) =>
      event.isAccepted &&
      event.attendees.length >= 2 &&
      (distance(event) <= STARTS_NEAR_MS ||
        (event.startsAt.getTime() <= start && start < event.endsAt.getTime()))
  )
  const [nearest, next] = sortBy(candidates, [distance])
  if (!nearest || (next && distance(next) === distance(nearest))) return null
  return nearest
}
