import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_LIST_PROPERTIES, KLAVIYO_NEXT_CURSOR_OUTPUT } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoListListsParams, KlaviyoListsResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoList,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_lists */
export const klaviyoListListsTool: ToolConfig<KlaviyoListListsParams, KlaviyoListsResponse> = {
  id: 'klaviyo_list_lists',
  name: 'Klaviyo List Lists',
  description: 'List Klaviyo lists, up to 10 per page, optionally filtered by name, ID, or date.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'name and id (any, equals); created and updated (greater-than)',
      'equals(name,"Newsletter")'
    ),
    ...klaviyoSortParam('created, id, name, updated'),
    ...klaviyoPageParams(10, 10),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/lists', {
        filter: params.filter,
        sort: params.sort,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { lists: items.map(mapKlaviyoList), nextCursor } }
  },
  outputs: {
    lists: {
      type: 'array',
      description: 'Lists on this page',
      items: { type: 'json', properties: KLAVIYO_LIST_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
