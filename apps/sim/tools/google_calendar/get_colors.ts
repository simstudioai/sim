import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  CALENDAR_API_BASE,
  type GoogleCalendarApiColorsResponse,
  type GoogleCalendarGetColorsParams,
  type GoogleCalendarGetColorsResponse,
} from '@/tools/google_calendar/types'
import type { ToolConfig } from '@/tools/types'

function toColorList(
  palette: GoogleCalendarApiColorsResponse['calendar']
): GoogleCalendarGetColorsResponse['output']['calendarColors'] {
  return Object.entries(palette ?? {}).map(([id, color]) => ({
    id,
    background: color.background,
    foreground: color.foreground,
  }))
}

const COLOR_ITEM = {
  type: 'object' as const,
  properties: {
    id: { type: 'string' as const, description: 'Color ID, used as colorId' },
    background: { type: 'string' as const, description: 'Background color (hex)' },
    foreground: { type: 'string' as const, description: 'Foreground color (hex)' },
  },
}

export const getColorsV2Tool: ToolConfig<
  GoogleCalendarGetColorsParams,
  GoogleCalendarGetColorsResponse
> = {
  id: 'google_calendar_get_colors_v2',
  name: 'Google Calendar Get Colors',
  description: 'Get the color IDs available for calendars and events, with their hex values.',
  version: '2.0.0',
  effect: 'read',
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
  },

  request: {
    url: () => `${CALENDAR_API_BASE}/colors`,
    method: 'GET',
    headers: (params: GoogleCalendarGetColorsParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response) => {
    const data: GoogleCalendarApiColorsResponse = await response.json()
    return {
      success: true,
      output: {
        updated: data.updated ?? null,
        calendarColors: toColorList(data.calendar),
        eventColors: toColorList(data.event),
      },
    }
  },

  outputs: {
    updated: {
      type: 'string',
      description: 'When the color palette last changed (RFC3339)',
      optional: true,
    },
    calendarColors: {
      type: 'array',
      description: 'Colors for calendars (calendar colorId values)',
      items: COLOR_ITEM,
    },
    eventColors: {
      type: 'array',
      description: 'Colors for events (event colorId values)',
      items: COLOR_ITEM,
    },
  },
}
