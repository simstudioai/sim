import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_FLOW_PROPERTIES, KLAVIYO_NEXT_CURSOR_OUTPUT } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoFlowsResponse, KlaviyoListFlowsParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoFlow,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_flows */
export const klaviyoListFlowsTool: ToolConfig<KlaviyoListFlowsParams, KlaviyoFlowsResponse> = {
  id: 'klaviyo_list_flows',
  name: 'Klaviyo List Flows',
  description:
    'List Klaviyo flows, up to 50 per page, optionally filtered by name, status, trigger type, archived state, or date.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      "id (any); name (contains, ends-with, equals, starts-with); status (equals); archived (equals); created and updated (equals, greater-or-equal, greater-than, less-or-equal, less-than); trigger_type (equals: 'Metric', 'Added to List', 'Unconfigured', 'Date Based', 'Price Drop', 'Low Inventory')",
      'equals(status,"live")'
    ),
    ...klaviyoSortParam('created, id, name, status, trigger_type, updated'),
    ...klaviyoPageParams(50, 50),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/flows', {
        filter: params.filter,
        sort: params.sort,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { flows: items.map(mapKlaviyoFlow), nextCursor } }
  },
  outputs: {
    flows: {
      type: 'array',
      description: 'Flows on this page',
      items: { type: 'json', properties: KLAVIYO_FLOW_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
