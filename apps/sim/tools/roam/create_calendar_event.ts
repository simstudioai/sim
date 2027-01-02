import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ROAM_CALENDAR_EVENT_OUTPUT_PROPERTIES,
  type RoamCreateCalendarEventParams,
  type RoamCreateCalendarEventResponse,
} from '@/tools/roam/types'
import {
  mapCalendarEvent,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
  toStringList,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamCreateCalendarEventTool: ToolConfig<
  RoamCreateCalendarEventParams,
  RoamCreateCalendarEventResponse
> = {
  id: 'roam_create_calendar_event',
  name: 'Roam Create Calendar Event',
  description:
    "Create an event on the host's connected calendar (Google or Microsoft) with a Roam meeting link attached. Roam emails the attendees.",
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Event title',
    },
    start: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Event start time (RFC 3339). For an all-day event only the date is used.',
    },
    end: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Event end time (RFC 3339). For an all-day event only the date is used.',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Event description',
    },
    attendees: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated attendee emails, each a plain address or "Name <user@example.com>"',
    },
    timeZone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'IANA timezone, e.g. America/New_York. Required for recurring events; defaults to UTC.',
    },
    allDay: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether this is an all-day event (default false)',
    },
    rrule: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'RFC 5545 recurrence rule for a recurring series, e.g. FREQ=WEEKLY;COUNT=10',
    },
    host: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Calendar host email. With a personal access token it defaults to the token owner and must match the owner's email if given.",
    },
  },

  request: {
    url: `${ROAM_API_BASE}/calendar.event.create`,
    method: 'POST',
    headers: (params) => roamHeaders(params.accessToken),
    body: (params) => {
      const body: Record<string, unknown> = {
        title: params.title,
        start: params.start.trim(),
        end: params.end.trim(),
      }
      if (params.description) body.description = params.description
      const attendees = toStringList(params.attendees)
      if (attendees.length > 0) body.attendees = attendees
      const timeZone = params.timeZone?.trim()
      if (timeZone) body.timeZone = timeZone
      const allDay = toBooleanFromInput(params.allDay)
      if (allDay !== undefined) body.allDay = allDay
      const rrule = params.rrule?.trim()
      if (rrule) body.rrule = rrule
      const host = params.host?.trim()
      if (host) body.host = host
      return body
    },
  },

  transformResponse: async (response) => {
    return { success: true, output: { event: mapCalendarEvent(await response.json()) } }
  },

  outputs: {
    event: {
      type: 'object',
      description: 'The created calendar event',
      properties: ROAM_CALENDAR_EVENT_OUTPUT_PROPERTIES,
    },
  },
}
