import { sortBy } from 'es-toolkit'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { MeetingActor } from '@/lib/meetings/access'
import { type CalendarReading, readCalendars } from '@/lib/meetings/calendar/accounts'
import type { CalendarEvent, CalendarProvider } from '@/lib/meetings/calendar/source'

/** How long before a meeting began and after it ended its event may lie. */
const AROUND_MS = 12 * 3_600_000
/** As many as someone will look through. */
const EVENTS_SHOWN = 50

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

export interface NearbyEvents {
  /** Every calendar the person has connected; none when there is nothing to read. */
  calendars: Omit<CalendarReading, 'events'>[]
  events: (CalendarEvent & { provider: CalendarProvider; account: string })[]
}

const endOf = ({ endedAt }: MeetingTime) => (endedAt ?? new Date()).getTime()

const windowAround = (meeting: MeetingTime) => ({
  from: new Date(meeting.startedAt.getTime() - AROUND_MS),
  to: new Date(endOf(meeting) + AROUND_MS),
})

type AccountEvent = NearbyEvents['events'][number]

/** Microsoft gives each occurrence of a series an iCalendar ID that no other calendar knows. */
const hasOwnUid = ({ provider, recurringEventId }: AccountEvent) =>
  provider === 'microsoft' && recurringEventId !== undefined

/**
 * Whether events of two accounts are one, as their iCalendar IDs tell. Where one of those means
 * nothing elsewhere, the same name at the same time will do.
 */
function isSameEvent(one: AccountEvent, other: AccountEvent): boolean {
  if (one.startsAt.getTime() !== other.startsAt.getTime()) return false
  if (one.iCalUid && one.iCalUid === other.iCalUid) return true
  return (
    (hasOwnUid(one) || hasOwnUid(other)) &&
    one.title !== undefined &&
    one.title === other.title &&
    one.endsAt.getTime() === other.endsAt.getTime()
  )
}

/** The events around a meeting, those it overlaps most first and then the nearest. */
export async function listNearbyEvents(
  actor: MeetingActor,
  meeting: MeetingTime
): Promise<NearbyEvents> {
  const readings = await readCalendars(actor, windowAround(meeting))
  const events: NearbyEvents['events'] = []
  for (const { provider, account, events: found } of readings) {
    const own = found.map((event) => ({ ...event, provider, account }))
    events.push(...own.filter((event) => !events.some((earlier) => isSameEvent(earlier, event))))
  }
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
