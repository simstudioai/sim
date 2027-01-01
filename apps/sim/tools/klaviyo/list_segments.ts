import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_NEXT_CURSOR_OUTPUT, KLAVIYO_SEGMENT_PROPERTIES } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoListSegmentsParams, KlaviyoSegmentsResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoSegment,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_segments */
export const klaviyoListSegmentsTool: ToolConfig<
  KlaviyoListSegmentsParams,
  KlaviyoSegmentsResponse
> = {
  id: 'klaviyo_list_segments',
  name: 'Klaviyo List Segments',
  description:
    'List Klaviyo segments, up to 10 per page, optionally filtered by name, ID, date, or whether they are active or starred.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'name and id (any, equals); created and updated (greater-than); is_active (any, equals); is_starred (equals)',
      'equals(is_active,true)'
    ),
    ...klaviyoSortParam('created, id, name, updated'),
    ...klaviyoPageParams(10, 10),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/segments', {
        filter: params.filter,
        sort: params.sort,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { segments: items.map(mapKlaviyoSegment), nextCursor } }
  },
  outputs: {
    segments: {
      type: 'array',
      description: 'Segments on this page',
      items: { type: 'json', properties: KLAVIYO_SEGMENT_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
