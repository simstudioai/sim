import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ROAM_MEETING_LIST_ITEM_OUTPUT_PROPERTIES,
  type RoamListMeetingsParams,
  type RoamListMeetingsResponse,
} from '@/tools/roam/types'
import {
  mapMeetingListItem,
  ROAM_ACCESS_TOKEN_PARAM,
  ROAM_API_BASE,
  roamHeaders,
  setQueryParam,
  toOptionalInteger,
  toStringList,
} from '@/tools/roam/utils'
import type { ToolConfig } from '@/tools/types'

export const roamListMeetingsTool: ToolConfig<RoamListMeetingsParams, RoamListMeetingsResponse> = {
  id: 'roam_list_meetings',
  name: 'Roam List Meetings',
  description:
    "List Roam meetings the token owner took part in, newest first, optionally with each meeting's AI summary, action items, and chapters.",
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'roam', credentialKind: 'service-account' },
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  params: {
    ...ROAM_ACCESS_TOKEN_PARAM,
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return meetings that started after this time (RFC 3339)',
    },
    before: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return meetings that started before this time (RFC 3339)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Meetings per page, 1 to 100 (default 10). Roam caps it at 10 when expand includes summary, actionItems, or chapters.',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor from a previous response',
    },
    expand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated fields to include on each meeting: summary, actionItems, chapters',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(`${ROAM_API_BASE}/meeting.list`)
      setQueryParam(url, 'after', params.after)
      setQueryParam(url, 'before', params.before)
      setQueryParam(url, 'limit', toOptionalInteger(params.limit, 'Limit'))
      setQueryParam(url, 'cursor', params.cursor)
      setQueryParam(url, 'expand', toStringList(params.expand).join(','))
      return url.toString()
    },
    method: 'GET',
    headers: (params) => roamHeaders(params.accessToken),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        meetings: toArray(data.meetings).map(mapMeetingListItem),
        nextCursor: toStringOrNull(data.nextCursor),
      },
    }
  },

  outputs: {
    meetings: {
      type: 'array',
      description: 'Meetings on this page, newest first',
      items: { type: 'object', properties: ROAM_MEETING_LIST_ITEM_OUTPUT_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page; absent on the last page',
      optional: true,
    },
  },
}
