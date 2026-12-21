import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  CALENDAR_API_BASE,
  type GoogleCalendarAddCalendarToListParams,
  type GoogleCalendarAddCalendarToListResponse,
  type GoogleCalendarApiCalendarListEntry,
} from '@/tools/google_calendar/types'
import type { ToolConfig } from '@/tools/types'

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

function readHexColor(value: string | undefined, field: string): string | undefined {
  const color = value?.trim()
  if (!color) return undefined
  if (!HEX_COLOR_PATTERN.test(color)) {
    throw new Error(`${field} must be a hex color like #0088aa`)
  }
  return color
}

function buildCalendarListEntry(params: GoogleCalendarAddCalendarToListParams) {
  const id = params.calendarId?.trim()
  if (!id) throw new Error('calendarId is required')

  const body: Record<string, string | boolean> = { id }
  const colorId = params.colorId?.toString().trim()
  if (colorId) body.colorId = colorId
  const backgroundColor = readHexColor(params.backgroundColor, 'backgroundColor')
  const foregroundColor = readHexColor(params.foregroundColor, 'foregroundColor')
  if (backgroundColor) body.backgroundColor = backgroundColor
  if (foregroundColor) body.foregroundColor = foregroundColor
  if (params.hidden !== undefined) body.hidden = params.hidden
  if (params.selected !== undefined) body.selected = params.selected
  const summaryOverride = params.summaryOverride?.trim()
  if (summaryOverride) body.summaryOverride = summaryOverride
  return body
}

export const addCalendarToListV2Tool: ToolConfig<
  GoogleCalendarAddCalendarToListParams,
  GoogleCalendarAddCalendarToListResponse
> = {
  id: 'google_calendar_add_calendar_to_list_v2',
  name: 'Google Calendar Add Calendar to List',
  description:
    "Subscribe to an existing calendar by adding it to the user's calendar list, optionally with a color and display name.",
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
      required: true,
      visibility: 'user-or-llm',
      description:
        'ID of the calendar to add (e.g., a colleague@example.com or an ...@group.calendar.google.com ID). The user needs access to it.',
    },
    colorId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Calendar color ID (from Get Colors calendarColors)',
    },
    backgroundColor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom background color as hex (#0088aa); overrides colorId',
    },
    foregroundColor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom foreground (text) color as hex (#ffffff); overrides colorId',
    },
    hidden: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Hide the calendar from the calendar list',
    },
    selected: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Show the calendar's events in the Calendar UI",
    },
    summaryOverride: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Display name the user sees for this calendar',
    },
  },

  request: {
    url: (params: GoogleCalendarAddCalendarToListParams) => {
      const usesRgb = Boolean(params.backgroundColor?.trim() || params.foregroundColor?.trim())
      return `${CALENDAR_API_BASE}/users/me/calendarList${usesRgb ? '?colorRgbFormat=true' : ''}`
    },
    method: 'POST',
    headers: (params: GoogleCalendarAddCalendarToListParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: buildCalendarListEntry,
  },

  transformResponse: async (response: Response) => {
    const data: GoogleCalendarApiCalendarListEntry = await response.json()
    return {
      success: true,
      output: {
        id: data.id,
        summary: data.summary,
        summaryOverride: data.summaryOverride ?? null,
        description: data.description ?? null,
        timeZone: data.timeZone ?? null,
        accessRole: data.accessRole,
        colorId: data.colorId ?? null,
        backgroundColor: data.backgroundColor ?? null,
        foregroundColor: data.foregroundColor ?? null,
        hidden: data.hidden ?? null,
        selected: data.selected ?? null,
        primary: data.primary ?? null,
        dataOwner: data.dataOwner ?? null,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Calendar ID' },
    summary: { type: 'string', description: 'Calendar title' },
    summaryOverride: {
      type: 'string',
      description: 'Display name set for this user',
      optional: true,
    },
    description: { type: 'string', description: 'Calendar description', optional: true },
    timeZone: { type: 'string', description: 'Calendar time zone', optional: true },
    accessRole: {
      type: 'string',
      description: "The user's access role: freeBusyReader, reader, writer, or owner",
    },
    colorId: { type: 'string', description: 'Calendar color ID', optional: true },
    backgroundColor: { type: 'string', description: 'Background color (hex)', optional: true },
    foregroundColor: { type: 'string', description: 'Foreground color (hex)', optional: true },
    hidden: { type: 'boolean', description: 'Whether the calendar is hidden', optional: true },
    selected: {
      type: 'boolean',
      description: "Whether the calendar's events are shown",
      optional: true,
    },
    primary: {
      type: 'boolean',
      description: "Whether this is the user's primary calendar",
      optional: true,
    },
    dataOwner: {
      type: 'string',
      description: 'Email of the data owner of a secondary calendar',
      optional: true,
    },
  },
}
