import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_SEGMENT_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoProfileIdParams, KlaviyoProfileSegmentsResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoSegment,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_segments_for_profile */
export const klaviyoGetProfileSegmentsTool: ToolConfig<
  KlaviyoProfileIdParams,
  KlaviyoProfileSegmentsResponse
> = {
  id: 'klaviyo_get_profile_segments',
  name: 'Klaviyo Get Profile Segments',
  description: 'Get the segments a Klaviyo profile belongs to.',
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
      klaviyoUrl(`/profiles/${safeUrlPathSegment(params.profileId, 'profileId')}/segments`),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items } = await readKlaviyoPage(response)
    return { success: true, output: { segments: items.map(mapKlaviyoSegment) } }
  },
  outputs: {
    segments: {
      type: 'array',
      description: 'Segments the profile belongs to',
      items: { type: 'json', properties: KLAVIYO_SEGMENT_PROPERTIES },
    },
  },
}
