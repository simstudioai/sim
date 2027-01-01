import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_PROFILE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM, KLAVIYO_PROFILE_WRITE_PARAMS } from '@/tools/klaviyo/params'
import type { KlaviyoProfileResponse, KlaviyoUpdateProfileParams } from '@/tools/klaviyo/types'
import {
  buildKlaviyoProfileAttributes,
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  mapKlaviyoProfile,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/update_profile */
export const klaviyoUpdateProfileTool: ToolConfig<
  KlaviyoUpdateProfileParams,
  KlaviyoProfileResponse
> = {
  id: 'klaviyo_update_profile',
  name: 'Klaviyo Update Profile',
  description: 'Update a Klaviyo profile by ID. Only the fields you set change.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    profileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the profile to update',
    },
    ...KLAVIYO_PROFILE_WRITE_PARAMS,
  },
  request: {
    url: (params) => klaviyoUrl(`/profiles/${safeUrlPathSegment(params.profileId, 'profileId')}`),
    method: 'PATCH',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => ({
      data: {
        type: 'profile',
        id: klaviyoTrimmed(params.profileId),
        attributes: buildKlaviyoProfileAttributes(params),
      },
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { profile: mapKlaviyoProfile(await readKlaviyoData(response)) },
  }),
  outputs: {
    profile: {
      type: 'json',
      description: 'The updated profile',
      properties: KLAVIYO_PROFILE_PROPERTIES,
    },
  },
}
