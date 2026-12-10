import { generateId } from '@sim/utils/id'
import { isRecordLike, toRecord } from '@sim/utils/object'
import type {
  CalendarAttendee,
  GoogleCalendarApiEventResponse,
  GoogleCalendarAttachmentInput,
  GoogleCalendarAutoDeclineMode,
  GoogleCalendarCreateParams,
  GoogleCalendarEventDetails,
  GoogleCalendarEventRequestBody,
  GoogleCalendarListParams,
  GoogleCalendarReminderOverride,
  GoogleCalendarWorkingLocationProperties,
} from '@/tools/google_calendar/types'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'

type EventDateTime = GoogleCalendarEventRequestBody['start']

const DEFAULT_TIME_ZONE = 'America/Los_Angeles'
const TZ_OFFSET_PATTERN = /([+-]\d{2}:?\d{2}|Z)$/

/**
 * Build a Google Calendar event date/time object from a user-supplied value.
 *
 * A date-only value (e.g. `2025-06-03`) produces an all-day `{ date }` object.
 * A datetime value produces `{ dateTime, timeZone? }`. An explicitly provided
 * timezone always wins. Otherwise a default zone is attached only for "naive"
 * datetimes that carry no UTC offset — when an offset is present it is authoritative
 * and is never overridden with a guessed zone, which would misalign the time.
 *
 * For recurring events the Calendar API requires a named `timeZone` on start/end;
 * callers should pass the user's timezone explicitly (an RFC3339 offset alone is
 * insufficient to expand a recurrence across DST).
 */
export function buildEventDateTime(value: string, timeZone: string | undefined): EventDateTime {
  const isDateOnly = !value.includes('T')
  if (isDateOnly) {
    return { date: value }
  }

  const hasOffset = TZ_OFFSET_PATTERN.test(value)
  const result: EventDateTime = { dateTime: value }
  if (timeZone) {
    result.timeZone = timeZone
  } else if (!hasOffset) {
    result.timeZone = DEFAULT_TIME_ZONE
  }
  return result
}

/** Normalize a comma/newline-separated string or array of attendee emails into `[{ email }]`. */
export function normalizeAttendees(
  attendees: string | string[] | undefined
): Array<{ email: string }> {
  if (!attendees) return []

  const list = Array.isArray(attendees)
    ? attendees
    : attendees.split(',').map((email) => email.trim())

  return list.filter((email) => email.length > 0).map((email) => ({ email }))
}

/**
 * Recurring events require a named `timeZone` on their timed start/end — the Calendar API
 * rejects them otherwise, and an RFC3339 offset is not a substitute (an IANA zone cannot be
 * derived from a fixed offset). Throws a clear error so we fail fast with guidance instead of
 * silently guessing a zone (which would misalign the recurrence) or sending an invalid request.
 * All-day recurring events (date-only values) do not need a timezone and are allowed.
 */
export function assertRecurringTimeZone(
  dateTimes: Array<string | undefined>,
  timeZone: string | undefined
): void {
  if (timeZone) return
  const hasTimedValue = dateTimes.some((value) => value?.includes('T'))
  if (hasTimedValue) {
    throw new Error(
      'Recurring events require a time zone. Provide the timeZone parameter (an IANA name, e.g. America/New_York).'
    )
  }
}

/** Normalize recurrence rules (single string, newline-separated string, or array) into an array. */
export function normalizeRecurrence(recurrence: string | string[] | undefined): string[] {
  if (!recurrence) return []

  const list = Array.isArray(recurrence) ? recurrence : recurrence.split('\n')

  return list.map((rule) => rule.trim()).filter((rule) => rule.length > 0)
}

interface EventCoreParams {
  startDateTime: string
  endDateTime: string
  timeZone?: string
  description?: string
  location?: string
  attendees?: string | string[]
  recurrence?: string | string[]
}

type EventCore = Pick<
  GoogleCalendarEventRequestBody,
  'start' | 'end' | 'description' | 'location' | 'attendees' | 'recurrence'
>

/**
 * The fields create and import share: start/end, description, location, attendees (any
 * `optionalAttendees` appended unless already required), and recurrence, which requires a named
 * time zone for timed events. Callers add the summary and their own fields around it.
 */
export function buildEventCore(
  params: EventCoreParams,
  optionalAttendeeEmails?: string | string[]
): EventCore {
  const recurrence = normalizeRecurrence(params.recurrence)
  if (recurrence.length > 0) {
    assertRecurringTimeZone([params.startDateTime, params.endDateTime], params.timeZone)
  }

  const core: EventCore = {
    start: buildEventDateTime(params.startDateTime, params.timeZone),
    end: buildEventDateTime(params.endDateTime, params.timeZone),
  }
  if (params.description) core.description = params.description
  if (params.location) core.location = params.location

  const attendees = normalizeAttendees(params.attendees)
  const requiredEmails = new Set(attendees.map(({ email }) => email.toLowerCase()))
  const optionalAttendees = normalizeOptionalAttendees(optionalAttendeeEmails).filter(
    ({ email }) => !requiredEmails.has(email.toLowerCase())
  )
  if (attendees.length > 0 || optionalAttendees.length > 0) {
    core.attendees = [...attendees, ...optionalAttendees]
  }

  if (recurrence.length > 0) core.recurrence = recurrence
  return core
}

/** Build a `conferenceData.createRequest` payload that asks Google to attach a Meet link. */
export function buildGoogleMeetConferenceData(): GoogleCalendarEventRequestBody['conferenceData'] {
  return {
    createRequest: {
      requestId: generateId(),
      conferenceSolutionKey: { type: 'hangoutsMeet' },
    },
  }
}

/** Normalize optional attendee emails into `[{ email, optional: true }]`. */
function normalizeOptionalAttendees(
  attendees: string | string[] | undefined
): Array<{ email: string; optional: true }> {
  return normalizeAttendees(attendees).map(({ email }) => ({ email, optional: true }))
}

const MAX_REMINDER_OVERRIDES = 5
const MAX_REMINDER_MINUTES = 40320

/**
 * Parse the reminders input into the Calendar `reminders` setting. Accepts a JSON string or
 * value that is either an array of `{ method, minutes }` overrides (custom reminders; `[]`
 * turns reminders off) or the API's own `{ useDefault, overrides }` object, so a previous
 * event's reminders can be copied as-is. Returns `undefined` when nothing usable was provided.
 */
function parseReminders(
  reminders: unknown
): { useDefault: boolean; overrides?: GoogleCalendarReminderOverride[] } | undefined {
  if (reminders === undefined || reminders === null) return undefined

  let parsed: unknown = reminders
  if (typeof reminders === 'string') {
    const trimmed = reminders.trim()
    if (!trimmed) return undefined
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('Reminders must be a JSON array like [{"method":"popup","minutes":10}]')
    }
  }

  if (isRecordLike(parsed)) {
    if (typeof parsed.useDefault !== 'boolean') {
      throw new Error('Reminders object needs a boolean useDefault, like {"useDefault":true}')
    }
    if (parsed.useDefault) return { useDefault: true }
    const overrides = parsed.overrides === undefined ? [] : parsed.overrides
    return { useDefault: false, overrides: validateReminderOverrides(overrides) }
  }

  return { useDefault: false, overrides: validateReminderOverrides(parsed) }
}

function validateReminderOverrides(parsed: unknown): GoogleCalendarReminderOverride[] {
  if (!Array.isArray(parsed)) {
    throw new Error('Reminders must be an array of { method, minutes } objects')
  }
  if (parsed.length > MAX_REMINDER_OVERRIDES) {
    throw new Error(`Google Calendar allows at most ${MAX_REMINDER_OVERRIDES} reminders per event`)
  }

  return parsed.map((entry: unknown) => {
    const rec = toRecord(entry)
    const method = rec.method
    const rawMinutes = rec.minutes
    const minutes =
      typeof rawMinutes === 'number'
        ? rawMinutes
        : typeof rawMinutes === 'string' && rawMinutes.trim() !== ''
          ? Number(rawMinutes)
          : Number.NaN
    if (method !== 'email' && method !== 'popup') {
      throw new Error('Each reminder needs a method of "email" or "popup"')
    }
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_REMINDER_MINUTES) {
      throw new Error(`Each reminder needs whole minutes between 0 and ${MAX_REMINDER_MINUTES}`)
    }
    return { method, minutes }
  })
}

interface EventOptionParams {
  visibility?: GoogleCalendarEventRequestBody['visibility']
  transparency?: GoogleCalendarEventRequestBody['transparency']
  colorId?: string
  reminders?: string | GoogleCalendarReminderOverride[]
}

/** Copy the optional visibility, show-as, color, and reminder settings onto an event body. */
export function applyEventOptions(
  body: Partial<GoogleCalendarEventRequestBody>,
  params: EventOptionParams
): void {
  if (params.visibility) body.visibility = params.visibility
  if (params.transparency) body.transparency = params.transparency
  const colorId = params.colorId?.toString().trim()
  if (colorId) body.colorId = colorId
  const reminders = parseReminders(params.reminders)
  if (reminders) body.reminders = reminders
}

/** Fields shared by every event-shaped output beyond the core id/summary/time/people fields. */
export function buildEventDetails(
  event: GoogleCalendarApiEventResponse
): GoogleCalendarEventDetails {
  return {
    hangoutLink: event.hangoutLink ?? null,
    conferenceData: event.conferenceData ?? null,
    recurrence: event.recurrence ?? null,
    recurringEventId: event.recurringEventId ?? null,
    originalStartTime: event.originalStartTime ?? null,
    reminders: event.reminders ?? null,
    visibility: event.visibility ?? null,
    transparency: event.transparency ?? null,
    colorId: event.colorId ?? null,
    eventType: event.eventType ?? null,
    iCalUID: event.iCalUID ?? null,
    created: event.created ?? null,
    updated: event.updated ?? null,
    attachments: event.attachments ?? null,
  }
}

export interface GoogleCalendarEventV2Response {
  success: boolean
  output: GoogleCalendarEventDetails & {
    id: string
    htmlLink: string
    hangoutLink: string | null
    status: string
    summary: string | null
    description: string | null
    location: string | null
    recurrence: string[] | null
    start: GoogleCalendarApiEventResponse['start']
    end: GoogleCalendarApiEventResponse['end']
    attendees: CalendarAttendee[] | null
    creator: GoogleCalendarApiEventResponse['creator'] | null
    organizer: GoogleCalendarApiEventResponse['organizer'] | null
  }
}

/** Map an Event resource (from insert or import) to the flat v2 event output. */
export async function transformEventV2Response(
  response: Response
): Promise<GoogleCalendarEventV2Response> {
  const data: GoogleCalendarApiEventResponse = await response.json()

  return {
    success: true,
    output: {
      ...buildEventDetails(data),
      id: data.id,
      htmlLink: data.htmlLink,
      hangoutLink: data.hangoutLink ?? null,
      status: data.status,
      summary: data.summary ?? null,
      description: data.description ?? null,
      location: data.location ?? null,
      recurrence: data.recurrence ?? null,
      start: data.start,
      end: data.end,
      attendees: data.attendees ?? null,
      creator: data.creator ?? null,
      organizer: data.organizer ?? null,
    },
  }
}

/** Output declarations for {@link buildEventDetails}, spread into each v2 event tool. */
export const EVENT_DETAIL_OUTPUTS: Record<keyof GoogleCalendarEventDetails, ToolOutputProperty> = {
  hangoutLink: { type: 'string', description: 'Google Meet link', optional: true },
  conferenceData: {
    type: 'json',
    description:
      'Conference details: conferenceId, conferenceSolution { name, key.type }, entryPoints [{ entryPointType (video, phone, sip, more), uri, label, pin, meetingCode, passcode }], notes',
    optional: true,
  },
  recurrence: {
    type: 'json',
    description: 'Recurrence rules (RRULE/EXRULE/RDATE/EXDATE)',
    optional: true,
  },
  recurringEventId: {
    type: 'string',
    description: 'For an instance of a recurring event, the ID of the recurring series',
    optional: true,
  },
  originalStartTime: {
    type: 'json',
    description: 'For an instance of a recurring event, its original start time in the series',
    optional: true,
  },
  reminders: {
    type: 'json',
    description: 'Reminders: useDefault and overrides [{ method (email or popup), minutes }]',
    optional: true,
  },
  visibility: {
    type: 'string',
    description: 'Visibility: default, public, private, or confidential',
    optional: true,
  },
  transparency: {
    type: 'string',
    description: 'Show as: opaque (busy) or transparent (free)',
    optional: true,
  },
  colorId: { type: 'string', description: 'Event color ID', optional: true },
  eventType: {
    type: 'string',
    description:
      'Event type: default, outOfOffice, focusTime, workingLocation, fromGmail, or birthday',
    optional: true,
  },
  iCalUID: {
    type: 'string',
    description: 'iCalendar UID (RFC 5545), shared across calendars',
    optional: true,
  },
  created: { type: 'string', description: 'Creation time (RFC3339)', optional: true },
  updated: { type: 'string', description: 'Last modification time (RFC3339)', optional: true },
  attachments: {
    type: 'json',
    description: 'File attachments [{ fileUrl, title, mimeType, iconLink, fileId }]',
    optional: true,
  },
}

/** Output declarations for {@link transformEventV2Response}. */
export const EVENT_V2_OUTPUTS: Record<string, ToolOutputProperty> = {
  ...EVENT_DETAIL_OUTPUTS,
  id: { type: 'string', description: 'Event ID' },
  htmlLink: { type: 'string', description: 'Event link' },
  hangoutLink: { type: 'string', description: 'Google Meet link', optional: true },
  status: { type: 'string', description: 'Event status' },
  summary: { type: 'string', description: 'Event title', optional: true },
  description: { type: 'string', description: 'Event description', optional: true },
  location: { type: 'string', description: 'Event location', optional: true },
  recurrence: { type: 'json', description: 'Recurrence rules', optional: true },
  start: { type: 'json', description: 'Event start' },
  end: { type: 'json', description: 'Event end' },
  attendees: { type: 'json', description: 'Event attendees', optional: true },
  creator: { type: 'json', description: 'Event creator', optional: true },
  organizer: { type: 'json', description: 'Event organizer', optional: true },
}

/** Optional create/update params for visibility, show-as, color, and reminders. */
export const EVENT_OPTION_PARAMS: ToolConfig['params'] = {
  visibility: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Event visibility: default, public, private, or confidential',
  },
  transparency: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Show as: opaque (busy, the default) or transparent (free)',
  },
  colorId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Event color ID ("1" to "11", from the Calendar colors endpoint)',
  },
  reminders: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Custom reminders replacing the calendar default, as a JSON array of up to 5 { method: "email" | "popup", minutes } objects (e.g., [{"method":"popup","minutes":10}]). Pass [] for no reminders.',
  },
}

function trimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const result = value.trim()
  return result || undefined
}

/**
 * The trimmed value when it is one of `allowed`, `undefined` when blank, and an error naming the
 * allowed values otherwise. `message` replaces the default error text.
 */
export function pickAllowed<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  message?: string
): T | undefined {
  const text = trimmed(value)
  if (text === undefined) return undefined
  if (!allowed.includes(text as T)) {
    throw new Error(message ?? `${field} must be one of: ${allowed.join(', ')}`)
  }
  return text as T
}

const MAX_ATTACHMENTS = 25

/**
 * Parse the attachments input into Calendar `attachments`. Accepts an array or JSON string of
 * `{ fileUrl, title?, mimeType? }` objects or plain URLs, or a newline/comma-separated list of
 * URLs. Returns `undefined` when nothing was provided, so callers leave attachments untouched
 * (and omit `supportsAttachments`).
 */
export function parseAttachments(value: unknown): GoogleCalendarAttachmentInput[] | undefined {
  if (value === undefined || value === null) return undefined

  let parsed: unknown = value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        throw new Error(
          'Attachments must be a JSON array like [{"fileUrl":"https://drive.google.com/...","title":"Agenda"}] or a list of file URLs'
        )
      }
    } else {
      parsed = trimmed.split(/[\n,]/)
    }
  }

  const list = Array.isArray(parsed) ? parsed : [parsed]
  const attachments = list
    .map((entry: unknown): GoogleCalendarAttachmentInput | null => {
      if (typeof entry === 'string') {
        const fileUrl = entry.trim()
        return fileUrl ? { fileUrl } : null
      }
      const rec = toRecord(entry)
      const fileUrl = trimmed(rec.fileUrl)
      if (!fileUrl) {
        throw new Error('Each attachment needs a fileUrl (for a Drive file, its webViewLink)')
      }
      const attachment: GoogleCalendarAttachmentInput = { fileUrl }
      const title = trimmed(rec.title)
      if (title) attachment.title = title
      const mimeType = trimmed(rec.mimeType)
      if (mimeType) attachment.mimeType = mimeType
      return attachment
    })
    .filter((attachment): attachment is GoogleCalendarAttachmentInput => attachment !== null)

  if (attachments.length === 0) return undefined
  if (attachments.length > MAX_ATTACHMENTS) {
    throw new Error(`Google Calendar allows at most ${MAX_ATTACHMENTS} attachments per event`)
  }
  return attachments
}

/**
 * Whether any attachments input was given, without parsing it: enough for the request URL to
 * decide on `supportsAttachments`, while the body does the full parse and validation.
 */
export function hasAttachmentsInput(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  return trimmed(value) !== undefined
}

const CREATABLE_EVENT_TYPES = ['default', 'outOfOffice', 'focusTime', 'workingLocation'] as const
const AUTO_DECLINE_MODES: readonly GoogleCalendarAutoDeclineMode[] = [
  'declineNone',
  'declineAllConflictingInvitations',
  'declineOnlyNewConflictingInvitations',
]
const CHAT_STATUSES = ['available', 'doNotDisturb'] as const
const WORKING_LOCATION_TYPES = ['homeOffice', 'officeLocation', 'customLocation'] as const
const ONE_DAY_MS = 24 * 60 * 60 * 1000

type EventTypeParams = Pick<
  GoogleCalendarCreateParams,
  | 'eventType'
  | 'autoDeclineMode'
  | 'declineMessage'
  | 'chatStatus'
  | 'workingLocationType'
  | 'workingLocationLabel'
  | 'officeBuildingId'
  | 'officeFloorId'
  | 'officeFloorSectionId'
  | 'officeDeskId'
  | 'startDateTime'
  | 'endDateTime'
>

/**
 * Set a status event's `eventType` and its properties on a new event, enforcing Google's rules
 * up front: out-of-office and focus-time events can't be all-day and must show as busy; a
 * working-location event must be public and show as free, and an all-day one spans exactly one
 * day. Show-as and visibility are filled in when the caller left them unset. Status events only
 * exist on primary calendars, which Google itself enforces. Leaves `default` events untouched.
 */
export function applyEventType(
  body: Partial<GoogleCalendarEventRequestBody>,
  params: EventTypeParams
): void {
  const eventType = pickAllowed(
    params.eventType,
    CREATABLE_EVENT_TYPES,
    'eventType',
    `Event type must be one of: ${CREATABLE_EVENT_TYPES.join(', ')} (birthday and fromGmail events can't be created this way)`
  )
  if (!eventType || eventType === 'default') return

  const startTimed = params.startDateTime.includes('T')
  const endTimed = params.endDateTime.includes('T')
  const isAllDay = !startTimed || !endTimed

  if (eventType === 'outOfOffice' || eventType === 'focusTime') {
    const label = eventType === 'outOfOffice' ? 'Out-of-office' : 'Focus-time'
    if (isAllDay) {
      throw new Error(`${label} events can't be all-day: give a start and end date and time`)
    }
    if (body.transparency === 'transparent') {
      throw new Error(`${label} events must show as busy (transparency "opaque")`)
    }
    body.transparency = 'opaque'

    const autoDeclineMode = pickAllowed(
      params.autoDeclineMode,
      AUTO_DECLINE_MODES,
      'autoDeclineMode'
    )
    const declineMessage = trimmed(params.declineMessage)
    if (eventType === 'outOfOffice') {
      body.eventType = 'outOfOffice'
      body.outOfOfficeProperties = {
        ...(autoDeclineMode && { autoDeclineMode }),
        ...(declineMessage && { declineMessage }),
      }
      return
    }
    const chatStatus = pickAllowed(params.chatStatus, CHAT_STATUSES, 'chatStatus')
    body.eventType = 'focusTime'
    body.focusTimeProperties = {
      ...(autoDeclineMode && { autoDeclineMode }),
      ...(declineMessage && { declineMessage }),
      ...(chatStatus && { chatStatus }),
    }
    return
  }

  const type = pickAllowed(
    params.workingLocationType,
    WORKING_LOCATION_TYPES,
    'workingLocationType'
  )
  if (!type) {
    throw new Error(
      'Working-location events need a workingLocationType: homeOffice, officeLocation, or customLocation'
    )
  }
  if (body.visibility && body.visibility !== 'public') {
    throw new Error('Working-location events must have visibility "public"')
  }
  if (body.transparency === 'opaque') {
    throw new Error('Working-location events must show as free (transparency "transparent")')
  }
  if (isAllDay) {
    const mixed = startTimed !== endTimed
    const span = Date.parse(params.endDateTime) - Date.parse(params.startDateTime)
    if (mixed || span !== ONE_DAY_MS) {
      throw new Error(
        'An all-day working-location event must cover exactly one day (end date = start date + 1)'
      )
    }
  }
  body.visibility = 'public'
  body.transparency = 'transparent'

  const label = trimmed(params.workingLocationLabel)
  const properties: GoogleCalendarWorkingLocationProperties = { type }
  if (type === 'homeOffice') {
    properties.homeOffice = {}
  } else if (type === 'customLocation') {
    properties.customLocation = label ? { label } : {}
  } else {
    const buildingId = trimmed(params.officeBuildingId)
    const floorId = trimmed(params.officeFloorId)
    const floorSectionId = trimmed(params.officeFloorSectionId)
    const deskId = trimmed(params.officeDeskId)
    properties.officeLocation = {
      ...(buildingId && { buildingId }),
      ...(floorId && { floorId }),
      ...(floorSectionId && { floorSectionId }),
      ...(deskId && { deskId }),
      ...(label && { label }),
    }
  }
  body.eventType = 'workingLocation'
  body.workingLocationProperties = properties
}

/** Create params for status events (out of office, focus time, working location). */
export const EVENT_TYPE_PARAMS: ToolConfig['params'] = {
  eventType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Event type: default, outOfOffice, focusTime, or workingLocation. Status events (all but default) work only on primary calendars and some Google Workspace accounts; out-of-office and focus-time events must be timed (not all-day) and show as busy; working-location events are public and show as free.',
  },
  autoDeclineMode: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Out-of-office or focus-time only: declineNone, declineAllConflictingInvitations, or declineOnlyNewConflictingInvitations',
  },
  declineMessage: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Out-of-office or focus-time only: message sent when an invitation is declined',
  },
  chatStatus: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Focus-time only: Google Chat status, available or doNotDisturb',
  },
  workingLocationType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Working-location only (required there): homeOffice, officeLocation, or customLocation',
  },
  workingLocationLabel: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Working-location only: label for a custom or office location',
  },
  officeBuildingId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Office location only: building ID (from the organization's Resources)",
  },
  officeFloorId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Office location only: floor ID',
  },
  officeFloorSectionId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Office location only: floor section ID',
  },
  officeDeskId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Office location only: desk ID',
  },
}

/** The attachments param shared by create, update, and import. */
export const ATTACHMENTS_PARAM: ToolConfig['params'] = {
  attachments: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      "Up to 25 file attachments, as a JSON array of { fileUrl, title?, mimeType? } (for a Google Drive file use its webViewLink) or a list of file URLs. When set, replaces the event's attachments; leave empty to keep them.",
  },
}

const LIST_EVENT_TYPES = [
  'birthday',
  'default',
  'focusTime',
  'fromGmail',
  'outOfOffice',
  'workingLocation',
] as const

/** Normalize the eventTypes filter (array or comma-separated string), validating each value. */
export function normalizeEventTypes(value: string | string[] | undefined): string[] {
  if (!value) return []
  const list = Array.isArray(value) ? value : value.split(',')
  const message = `eventTypes values must be among: ${LIST_EVENT_TYPES.join(', ')}`
  const types = list
    .map((type) => pickAllowed(String(type), LIST_EVENT_TYPES, 'eventTypes', message))
    .filter((type): type is (typeof LIST_EVENT_TYPES)[number] => type !== undefined)
  return [...new Set(types)]
}

const SYNC_TOKEN_INCOMPATIBLE: Array<keyof GoogleCalendarListParams> = [
  'timeMin',
  'timeMax',
  'q',
  'updatedMin',
]

/**
 * Google rejects a sync token combined with time bounds, search, ordering, or updatedMin, and
 * with showDeleted=false. Fail before the request with the offending fields named. Ordering is
 * not a conflict here: the list tool never sends orderBy with a sync token.
 */
export function assertSyncTokenCompatible(params: GoogleCalendarListParams): void {
  const conflicts: string[] = SYNC_TOKEN_INCOMPATIBLE.filter((key) => {
    const value = params[key]
    return value !== undefined && value !== null && value !== ''
  })
  if (params.showDeleted === false) conflicts.push('showDeleted=false')
  if (conflicts.length > 0) {
    throw new Error(
      `A sync token can't be combined with ${conflicts.join(', ')}. Remove them, or drop the sync token for a filtered list.`
    )
  }
}
