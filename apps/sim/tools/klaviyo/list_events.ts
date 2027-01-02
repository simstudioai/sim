import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_EVENT_PROPERTIES, KLAVIYO_NEXT_CURSOR_OUTPUT } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoEventsResponse, KlaviyoListEventsParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoEvent,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_events */
export const klaviyoListEventsTool: ToolConfig<KlaviyoListEventsParams, KlaviyoEventsResponse> = {
  id: 'klaviyo_list_events',
  name: 'Klaviyo List Events',
  description:
    'List Klaviyo events one page at a time, optionally filtered by metric, profile, event property, or time.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'metric_id and profile_id (equals; custom metrics are not supported); profile and metric (has); properties.<key> (equals); datetime and timestamp (greater-or-equal, greater-than, less-or-equal, less-than)',
      'and(equals(metric_id,"UMTLbD"),greater-than(datetime,2024-01-01T00:00:00Z))'
    ),
    ...klaviyoSortParam('datetime, timestamp'),
    ...klaviyoPageParams(200, 1000),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/events', {
        filter: params.filter,
        sort: params.sort,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { events: items.map(mapKlaviyoEvent), nextCursor } }
  },
  outputs: {
    events: {
      type: 'array',
      description: 'Events on this page',
      items: { type: 'json', properties: KLAVIYO_EVENT_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
