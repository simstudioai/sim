import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_PROFILE_PROPERTIES } from '@/tools/klaviyo/outputs'
import {
  KLAVIYO_ACCESS_TOKEN_PARAM,
  KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM,
} from '@/tools/klaviyo/params'
import type { KlaviyoGetProfileParams, KlaviyoProfileResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoProfileAdditionalFields,
  klaviyoUrl,
  mapKlaviyoProfile,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_profile */
export const klaviyoGetProfileTool: ToolConfig<KlaviyoGetProfileParams, KlaviyoProfileResponse> = {
  id: 'klaviyo_get_profile',
  name: 'Klaviyo Get Profile',
  description:
    'Get a Klaviyo profile by ID, optionally with its consent status, predictive analytics, and hashed identifiers.',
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
      description: 'Klaviyo profile ID (e.g. 01GDDKASAP8TKDDA2GRZDSVP4H)',
    },
    ...KLAVIYO_PROFILE_ADDITIONAL_FIELDS_PARAM,
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/profiles/${safeUrlPathSegment(params.profileId, 'profileId')}`, {
        'additional-fields[profile]': klaviyoProfileAdditionalFields(params.additionalFields),
      }),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { profile: mapKlaviyoProfile(await readKlaviyoData(response)) },
  }),
  outputs: {
    profile: { type: 'json', description: 'The profile', properties: KLAVIYO_PROFILE_PROPERTIES },
  },
}
