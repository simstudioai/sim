import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_CAMPAIGN_PROPERTIES, KLAVIYO_NEXT_CURSOR_OUTPUT } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type { KlaviyoCampaignsResponse, KlaviyoListCampaignsParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoCampaign,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/get_campaigns */
export const klaviyoListCampaignsTool: ToolConfig<
  KlaviyoListCampaignsParams,
  KlaviyoCampaignsResponse
> = {
  id: 'klaviyo_list_campaigns',
  name: 'Klaviyo List Campaigns',
  description:
    'List Klaviyo campaigns one page at a time, optionally filtered by name, ID, builder, archived state, or date.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...klaviyoFilterParam(
      'id (any); name (contains); archived (equals); builder (equals); created_at and updated_at (greater-or-equal, greater-than, less-or-equal, less-than)',
      'contains(name,"Black Friday")'
    ),
    ...klaviyoSortParam('created_at, id, name, updated_at'),
    ...klaviyoPageParams(100, 100),
  },
  request: {
    url: (params) =>
      klaviyoUrl('/campaigns', {
        filter: params.filter,
        sort: params.sort,
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return { success: true, output: { campaigns: items.map(mapKlaviyoCampaign), nextCursor } }
  },
  outputs: {
    campaigns: {
      type: 'array',
      description: 'Campaigns on this page',
      items: { type: 'json', properties: KLAVIYO_CAMPAIGN_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
