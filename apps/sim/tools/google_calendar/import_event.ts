import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  CALENDAR_API_BASE,
  type GoogleCalendarImportEventParams,
  type GoogleCalendarImportEventRequestBody,
} from '@/tools/google_calendar/types'
import {
  ATTACHMENTS_PARAM,
  applyEventOptions,
  buildEventCore,
  EVENT_DETAIL_OUTPUTS,
  EVENT_OPTION_PARAMS,
  type GoogleCalendarEventV2Response,
  hasAttachmentsInput,
  parseAttachments,
  pickAllowed,
  transformEventV2Response,
} from '@/tools/google_calendar/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const IMPORT_STATUSES = ['confirmed', 'tentative', 'cancelled'] as const

function buildImportBody(
  params: GoogleCalendarImportEventParams
): GoogleCalendarImportEventRequestBody {
  const iCalUID = params.iCalUID?.trim()
  if (!iCalUID) throw new Error('iCalUID is required to import an event')

  const body: GoogleCalendarImportEventRequestBody = { iCalUID, ...buildEventCore(params) }
  if (params.summary) body.summary = params.summary

  const status = pickAllowed(params.status, IMPORT_STATUSES, 'status')
  if (status) body.status = status

  applyEventOptions(body, params)

  const attachments = parseAttachments(params.attachments)
  if (attachments) body.attachments = attachments
  return body
}

export const importEventV2Tool: ToolConfig<
  GoogleCalendarImportEventParams,
  GoogleCalendarEventV2Response
> = {
  id: 'google_calendar_import_event_v2',
  name: 'Google Calendar Import Event',
  description:
    'Import a private copy of an existing event (identified by its iCalendar UID) into a calendar, without sending invitations. Only default events can be imported.',
  version: '2.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.GOOGLE_CALENDAR_ERRORS,

  oauth: {
    required: true,
    provider: 'google-calendar',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Access token for Google Calendar API',
    },
    calendarId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Calendar to import into (e.g., primary or calendar@group.calendar.google.com)',
    },
    iCalUID: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'iCalendar UID (RFC 5545) of the event; importing the same UID again updates the copy',
    },
    summary: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Event title',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Event description',
    },
    location: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Event location',
    },
    startDateTime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Start time. Use a datetime with timezone offset (2025-06-03T10:00:00-08:00) or a date (2025-06-03) for an all-day event',
    },
    endDateTime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'End time. Use a datetime with timezone offset (2025-06-03T11:00:00-08:00) or a date (2025-06-04) for an all-day event',
    },
    timeZone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'IANA time zone (e.g., America/Los_Angeles). Required for recurring timed events; otherwise only needed when the datetime omits a UTC offset.',
    },
    attendees: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Attendee email addresses recorded on the copy (no invitations are sent)',
    },
    recurrence: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Recurrence rule(s) in RFC 5545 format (e.g., RRULE:FREQ=WEEKLY;BYDAY=MO). Separate multiple rules with newlines.',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Event status: confirmed (default), tentative, or cancelled',
    },
    ...EVENT_OPTION_PARAMS,
    ...ATTACHMENTS_PARAM,
  },

  request: {
    url: (params: GoogleCalendarImportEventParams) => {
      const calendarId = params.calendarId || 'primary'
      const query = hasAttachmentsInput(params.attachments) ? '?supportsAttachments=true' : ''
      return `${CALENDAR_API_BASE}/calendars/${safeUrlPathSegment(calendarId, 'calendarId')}/events/import${query}`
    },
    method: 'POST',
    headers: (params: GoogleCalendarImportEventParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: buildImportBody,
  },

  transformResponse: transformEventV2Response,
  outputs: {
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
  },
}
