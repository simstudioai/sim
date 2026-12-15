import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  CleanedOutlookCalendar,
  OutlookAccessTokenParams,
  OutlookResultsResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_CALENDAR_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { outlookGraphHeaders } from '@/tools/outlook/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

interface OutlookListCalendarsParams extends OutlookAccessTokenParams {
  pageToken?: string
}

function cleanCalendar(value: unknown): CleanedOutlookCalendar {
  const calendar = toRecord(value)
  const owner = toRecordOrNull(calendar.owner)
  return {
    id: toStringOrNull(calendar.id) ?? '',
    name: toStringOrNull(calendar.name),
    color: toStringOrNull(calendar.color),
    isDefaultCalendar: toBooleanOrNull(calendar.isDefaultCalendar),
    canEdit: toBooleanOrNull(calendar.canEdit),
    owner: owner
      ? { name: toStringOrNull(owner.name), address: toStringOrNull(owner.address) }
      : null,
  }
}

export const outlookListCalendarsTool: ToolConfig<
  OutlookListCalendarsParams,
  OutlookResultsResponse<CleanedOutlookCalendar[]>
> = {
  id: 'outlook_list_calendars',
  name: 'Outlook List Calendars',
  description: "List the signed-in user's Outlook calendars",
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'outlook',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextLink from a previous call to fetch the next page of calendars',
    },
  },

  request: {
    url: (params) =>
      params.pageToken
        ? assertGraphNextPageUrlForCollection(params.pageToken, ['calendars'])
        : microsoftGraphUrl(
            '/v1.0/me/calendars?$select=id,name,color,isDefaultCalendar,canEdit,owner&$top=100'
          ),
    method: 'GET',
    headers: (params) => outlookGraphHeaders(params.accessToken),
  },

  transformResponse: async (response: Response) => {
    const data = toRecord(await response.json())
    const calendars = toArray(data.value).map(cleanCalendar)
    return {
      success: true,
      output: {
        message: `Found ${calendars.length} calendar(s).`,
        results: calendars,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'array',
      description: 'Calendars',
      items: { type: 'object', properties: OUTLOOK_CALENDAR_OUTPUT_PROPERTIES },
    },
    nextLink: {
      type: 'string',
      description: 'Pass as pageToken to fetch the next page; null on the last page',
      optional: true,
      nullable: true,
    },
  },
}
