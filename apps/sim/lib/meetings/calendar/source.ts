import type { MeetingCalendarEvent } from '@sim/db/schema'
import {
  isValidEmailSyntax,
  normalizeEmail,
  sanitizeForJsonb,
  truncateAtCodePoint,
} from '@sim/utils/string'
import { z } from 'zod'
import { parseUtcDateTime } from '@/lib/core/utils/utc-date-time'
import { providerText } from '@/lib/knowledge/provider-text'
import {
  MEETING_ATTENDEES_MAX,
  MEETING_INVITE_MAX_LENGTH,
  MEETING_TITLE_MAX_LENGTH,
} from '@/lib/meetings/constants'

export type CalendarProvider = MeetingCalendarEvent['provider']

export interface CalendarWindow {
  from: Date
  to: Date
}

interface CalendarAttendee {
  /** Lower case. */
  email: string
  name: string | null
  isOrganizer: boolean
}

/** One occurrence of an event. What people typed into it is cleaned and bounded, ready to store. */
export interface CalendarEvent {
  calendarId: string
  eventId: string
  iCalUid?: string
  recurringEventId?: string
  title?: string
  description?: string
  startsAt: Date
  endsAt: Date
  attendees: CalendarAttendee[]
  /** The person organized it or said yes, rather than only being invited or answering maybe. */
  isAccepted: boolean
  /** The address the person is invited at, when their calendar says. Lower case. */
  ownAddress?: string
}

/** A person's primary calendar. */
export interface CalendarSource {
  /**
   * The events in a window that the person may have been at, recurring ones as their occurrences:
   * none that is cancelled, that they declined, or that lasts whole days.
   */
  listEvents(window: CalendarWindow): Promise<CalendarEvent[]>
}

/** An ID as calendars give them. One that is anything else is not stored or indexed. */
export const calendarIdentifier = z.string().regex(/^[\x21-\x7e]{1,1024}$/)

const NAME_MAX_LENGTH = 200
/** Markup is many times longer than its text, and is cut before it is read as text. */
const INVITE_MARKUP_MAX_LENGTH = 10 * MEETING_INVITE_MAX_LENGTH

function singleLine(text: string | null | undefined, maxLength: number): string | undefined {
  const line = sanitizeForJsonb(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateAtCodePoint(line, maxLength, '') || undefined
}

function inviteText(description: string | null | undefined): string | undefined {
  const markup = truncateAtCodePoint(description ?? '', INVITE_MARKUP_MAX_LENGTH, '')
  const text = sanitizeForJsonb(providerText(markup, 'auto')).trim()
  return truncateAtCodePoint(text, MEETING_INVITE_MAX_LENGTH, '') || undefined
}

/** A person as a calendar names them. */
interface RawAttendee {
  email?: string | null
  name?: string | null
  isOrganizer: boolean
}

function address(email: string | null | undefined): string | undefined {
  const normalized = normalizeEmail(email ?? '')
  return isValidEmailSyntax(normalized) ? normalized : undefined
}

/** Each address once, the organizer first so that a long list never loses them. */
function uniqueAttendees(people: RawAttendee[]): CalendarAttendee[] {
  const attendees = new Map<string, CalendarAttendee>()
  for (const { isOrganizer, ...person } of [
    ...people.filter((person) => person.isOrganizer),
    ...people.filter((person) => !person.isOrganizer),
  ]) {
    const email = address(person.email)
    if (!email || attendees.has(email)) continue
    const name = singleLine(person.name, NAME_MAX_LENGTH)
    attendees.set(email, {
      email,
      name: name && normalizeEmail(name) !== email ? name : null,
      isOrganizer,
    })
  }
  return [...attendees.values()].slice(0, MEETING_ATTENDEES_MAX)
}

/** An event with a time, as its calendar sent it. */
interface RawEvent {
  calendarId: string
  eventId: string
  iCalUid: string | undefined
  recurringEventId: string | undefined
  title: string | null | undefined
  description: string | null | undefined
  /** ISO 8601, in UTC when it names no offset. */
  start: string
  end: string
  /** Without rooms and equipment. */
  attendees: RawAttendee[]
  isAccepted: boolean
  ownAddress: string | null | undefined
}

/** The event as Sim keeps it, or null when its times make no sense. */
export function calendarEvent(raw: RawEvent): CalendarEvent | null {
  const startsAt = parseUtcDateTime(raw.start)
  const endsAt = parseUtcDateTime(raw.end)
  if (!startsAt || !endsAt || endsAt < startsAt) return null
  return {
    calendarId: raw.calendarId,
    eventId: raw.eventId,
    iCalUid: raw.iCalUid,
    recurringEventId: raw.recurringEventId,
    title: singleLine(raw.title, MEETING_TITLE_MAX_LENGTH),
    description: inviteText(raw.description),
    startsAt,
    endsAt,
    attendees: uniqueAttendees(raw.attendees),
    isAccepted: raw.isAccepted,
    ownAddress: address(raw.ownAddress),
  }
}
