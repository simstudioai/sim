import { sortBy, uniqBy } from 'es-toolkit'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { MeetingActor } from '@/lib/meetings/access'
import { type CalendarReading, readCalendars } from '@/lib/meetings/calendar/accounts'
import type { CalendarEvent, CalendarProvider } from '@/lib/meetings/calendar/source'
import { MEETING_CALENDAR_EVENTS_MAX } from '@/lib/meetings/constants'

/** How long before a meeting began and after it ended its event may lie. */
const AROUND_MS = 12 * 3_600_000
/** How soon after a recording starts the event it is of may begin. */
const STARTS_WITHIN_MS = 15 * 60_000
/**
 * How long after it began the recorder may still offer an event, as to a Mac that just woke: as
 * long as it waits between looks, so a look that failed leaves the next one in time.
 */
const BEGAN_WITHIN_MS = 10 * 60_000
/** Calendars return events beginning before a window ends, so one beginning at its end needs this. */
const WINDOW_END_SLACK_MS = 1_000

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

function eventsRead(
  readings: CalendarReading[],
  keep: (event: CalendarEvent) => boolean = () => true
): ReadEvent[] {
  const found = readings.flatMap(({ provider, account, events }) =>
    events.filter(keep).map((event) => ({ ...event, provider, account }))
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
    ]).slice(0, MEETING_CALENDAR_EVENTS_MAX),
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

/** One the person organized or accepted, with someone else in it: a meeting worth recording. */
const isMeeting = ({ isAccepted, attendees }: CalendarEvent) => isAccepted && attendees.length >= 2

/**
 * The event a recording that starts now is of: a meeting under way or beginning within 15 minutes.
 * The one the recorder offered to record, when it is one of them; otherwise, of several, the one
 * that begins nearest. None when two begin as near, or no calendar can be read.
 */
export async function findStartingEvent(
  actor: MeetingActor,
  startedAt: Date,
  offered?: CalendarEventReference
): Promise<ReadEvent | null> {
  const start = startedAt.getTime()
  const readings = await readCalendars(actor, {
    from: startedAt,
    to: new Date(start + STARTS_WITHIN_MS + WINDOW_END_SLACK_MS),
  })
  // Filtered before copies merge, so a copy answered maybe can't hide one accepted elsewhere.
  const candidates = eventsRead(
    readings,
    (event) =>
      isMeeting(event) &&
      start < event.endsAt.getTime() &&
      event.startsAt.getTime() - start <= STARTS_WITHIN_MS
  )
  const chosen =
    offered &&
    candidates.find(
      ({ provider, calendarId, eventId }) =>
        provider === offered.provider &&
        calendarId === offered.calendarId &&
        eventId === offered.eventId
    )
  if (chosen) return chosen
  const distance = ({ startsAt }: CalendarEvent) => Math.abs(startsAt.getTime() - start)
  const [nearest, next] = sortBy(candidates, [distance])
  if (!nearest || (next && distance(next) === distance(nearest))) return null
  return nearest
}

/**
 * The meetings the recorder offers to record as they begin: those beginning within 15 minutes, or
 * in the last 10 and not yet over, soonest first. `complete` is false while a connected calendar
 * cannot be reached, or when there were more than are returned, so the recorder keeps the meetings
 * it was told of before.
 */
export async function listUpcomingEvents(
  actor: MeetingActor,
  now: Date
): Promise<{ events: ReadEvent[]; complete: boolean }> {
  const from = now.getTime() - BEGAN_WITHIN_MS
  const to = now.getTime() + STARTS_WITHIN_MS
  const readings = await readCalendars(actor, {
    from: new Date(from),
    to: new Date(to + WINDOW_END_SLACK_MS),
  })
  const upcoming = eventsRead(readings, (event) => {
    const startsAt = event.startsAt.getTime()
    return (
      isMeeting(event) &&
      startsAt >= from &&
      startsAt <= to &&
      event.endsAt.getTime() > now.getTime()
    )
  })
  return {
    events: sortBy(upcoming, [({ startsAt }) => startsAt.getTime()]).slice(
      0,
      MEETING_CALENDAR_EVENTS_MAX
    ),
    complete:
      upcoming.length <= MEETING_CALENDAR_EVENTS_MAX &&
      readings.every(({ status }) => status !== 'unavailable'),
  }
}
