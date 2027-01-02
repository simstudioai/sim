import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_SEGMENT_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoGetSegmentParams, KlaviyoSegmentResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoSegment,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_segment */
export const klaviyoGetSegmentTool: ToolConfig<KlaviyoGetSegmentParams, KlaviyoSegmentResponse> = {
  id: 'klaviyo_get_segment',
  name: 'Klaviyo Get Segment',
  description:
    'Get a Klaviyo segment by ID with its definition, optionally with its profile count.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    segmentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Klaviyo segment ID',
    },
    includeProfileCount: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Include the number of profiles in the segment. Lowers the rate limit to 1 request per second.',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/segments/${safeUrlPathSegment(params.segmentId, 'segmentId')}`, {
        'additional-fields[segment]': params.includeProfileCount ? 'profile_count' : undefined,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { segment: mapKlaviyoSegment(await readKlaviyoData(response)) },
  }),
  outputs: {
    segment: { type: 'json', description: 'The segment', properties: KLAVIYO_SEGMENT_PROPERTIES },
  },
}
