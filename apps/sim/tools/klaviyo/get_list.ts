import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_LIST_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoGetListParams, KlaviyoListResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoList,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_list */
export const klaviyoGetListTool: ToolConfig<KlaviyoGetListParams, KlaviyoListResponse> = {
  id: 'klaviyo_get_list',
  name: 'Klaviyo Get List',
  description: 'Get a Klaviyo list by ID, optionally with its profile count.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo list ID (e.g. Y6nRLr)',
    },
    includeProfileCount: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Include the number of profiles in the list. Lowers the rate limit to 1 request per second.',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/lists/${safeUrlPathSegment(params.listId, 'listId')}`, {
        'additional-fields[list]': params.includeProfileCount ? 'profile_count' : undefined,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { list: mapKlaviyoList(await readKlaviyoData(response)) },
  }),
  outputs: {
    list: { type: 'json', description: 'The list', properties: KLAVIYO_LIST_PROPERTIES },
  },
}
