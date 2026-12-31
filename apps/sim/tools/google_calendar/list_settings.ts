import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  CALENDAR_API_BASE,
  type GoogleCalendarApiSettingsResponse,
  type GoogleCalendarListSettingsParams,
  type GoogleCalendarListSettingsResponse,
} from '@/tools/google_calendar/types'
import type { ToolConfig } from '@/tools/types'

export const listSettingsV2Tool: ToolConfig<
  GoogleCalendarListSettingsParams,
  GoogleCalendarListSettingsResponse
> = {
  id: 'google_calendar_list_settings_v2',
  name: 'Google Calendar List Settings',
  description:
    "List the user's Calendar settings, such as timezone, locale, weekStart, format24HourTime, and defaultEventLength.",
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
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of settings per page (default 100, max 250)',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Token for retrieving the next page of results',
    },
    syncToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'nextSyncToken from an earlier full list: returns only settings changed since then',
    },
  },

  request: {
    url: (params: GoogleCalendarListSettingsParams) => {
      const queryParams = new URLSearchParams()
      if (params.maxResults !== undefined && params.maxResults !== null) {
        const maxResults = Number(params.maxResults)
        if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 250) {
          throw new Error('maxResults must be a whole number between 1 and 250')
        }
        queryParams.append('maxResults', String(maxResults))
      }
      if (params.pageToken) queryParams.append('pageToken', params.pageToken)
      const syncToken = params.syncToken?.trim()
      if (syncToken) queryParams.append('syncToken', syncToken)
      const queryString = queryParams.toString()
      return `${CALENDAR_API_BASE}/users/me/settings${queryString ? `?${queryString}` : ''}`
    },
    method: 'GET',
    headers: (params: GoogleCalendarListSettingsParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response) => {
    const data: GoogleCalendarApiSettingsResponse = await response.json()
    return {
      success: true,
      output: {
        settings: (data.items ?? []).map((item) => ({ id: item.id, value: item.value })),
        nextPageToken: data.nextPageToken ?? null,
        nextSyncToken: data.nextSyncToken ?? null,
      },
    }
  },

  outputs: {
    settings: {
      type: 'array',
      description: 'User settings',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Setting name (e.g., timezone, locale, weekStart)' },
          value: { type: 'string', description: 'Setting value' },
        },
      },
    },
    nextPageToken: { type: 'string', description: 'Next page token', optional: true },
    nextSyncToken: {
      type: 'string',
      description: 'Sync token for incremental sync, returned on the last page',
      optional: true,
    },
  },
}
