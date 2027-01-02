import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  KLAVIYO_MEMBER_PROFILE_PROPERTIES,
  KLAVIYO_NEXT_CURSOR_OUTPUT,
} from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM,
  klaviyoFilterParam,
  klaviyoPageParams,
  klaviyoSortParam,
} from '@/tools/klaviyo/params'
import type {
  KlaviyoListProfilesForSegmentParams,
  KlaviyoMemberProfilesResponse,
} from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoProfileAdditionalFields,
  klaviyoUrl,
  mapKlaviyoMemberProfile,
  readKlaviyoPage,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_profiles_for_segment */
export const klaviyoGetSegmentProfilesTool: ToolConfig<
  KlaviyoListProfilesForSegmentParams,
  KlaviyoMemberProfilesResponse
> = {
  id: 'klaviyo_get_segment_profiles',
  name: 'Klaviyo Get Segment Profiles',
  description:
    'List the profiles in a Klaviyo segment one page at a time, optionally filtered by profile ID, email, phone number, or when they joined.',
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
    ...klaviyoFilterParam(
      'profile_id and email and phone_number and push_token (any, equals); _kx (equals); joined_group_at (greater-or-equal, greater-than, less-or-equal, less-than)',
      'greater-than(joined_group_at,2024-01-01T00:00:00Z)'
    ),
    ...klaviyoSortParam('joined_group_at'),
    ...KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM,
    ...klaviyoPageParams(20, 100),
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/segments/${safeUrlPathSegment(params.segmentId, 'segmentId')}/profiles`, {
        filter: params.filter,
        sort: params.sort,
        'additional-fields[profile]': klaviyoProfileAdditionalFields(params.additionalFields),
        'page[size]': params.pageSize,
        'page[cursor]': params.pageCursor,
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const { items, nextCursor } = await readKlaviyoPage(response)
    return {
      success: true,
      output: { profiles: items.map(mapKlaviyoMemberProfile), nextCursor },
    }
  },
  outputs: {
    profiles: {
      type: 'array',
      description: 'Profiles on this page',
      items: { type: 'json', properties: KLAVIYO_MEMBER_PROFILE_PROPERTIES },
    },
    nextCursor: KLAVIYO_NEXT_CURSOR_OUTPUT,
  },
}
