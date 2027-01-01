import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_LIST_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoProfileIdParams, KlaviyoProfileListsResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoList,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_lists_for_profile */
export const klaviyoGetProfileListsTool: ToolConfig<
  KlaviyoProfileIdParams,
  KlaviyoProfileListsResponse
> = {
  id: 'klaviyo_get_profile_lists',
  name: 'Klaviyo Get Profile Lists',
  description: 'Get the lists a Klaviyo profile belongs to.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    profileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo profile ID',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/profiles/${safeUrlPathSegment(params.profileId, 'profileId')}/lists`),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items } = await readKlaviyoPage(response)
    return { success: true, output: { lists: items.map(mapKlaviyoList) } }
  },
  outputs: {
    lists: {
      type: 'array',
      description: 'Lists the profile belongs to',
      items: { type: 'json', properties: KLAVIYO_LIST_PROPERTIES },
    },
  },
}
