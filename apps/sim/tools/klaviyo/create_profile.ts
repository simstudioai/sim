import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_PROFILE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM, KLAVIYO_PROFILE_WRITE_PARAMS } from '@/tools/klaviyo/params'
import type { KlaviyoCreateProfileParams, KlaviyoProfileResponse } from '@/tools/klaviyo/types'
import {
  buildKlaviyoProfileAttributes,
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoUrl,
  mapKlaviyoProfile,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/create_profile */
export const klaviyoCreateProfileTool: ToolConfig<
  KlaviyoCreateProfileParams,
  KlaviyoProfileResponse
> = {
  id: 'klaviyo_create_profile',
  name: 'Klaviyo Create Profile',
  description:
    'Create a Klaviyo profile. Include an email, phone number, or external ID to identify the person. Use Create or Update Profile when the person may already exist. This does not subscribe the profile to marketing.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: { ...KLAVIYO_ACCESS_TOKEN_PARAM, ...KLAVIYO_PROFILE_WRITE_PARAMS },
  request: {
    url: () => klaviyoUrl('/profiles'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const attributes = buildKlaviyoProfileAttributes(params)
      if (!attributes.email && !attributes.phone_number && !attributes.external_id) {
        throw new Error('Give an email, phoneNumber or externalId for the profile')
      }
      return { data: { type: 'profile', attributes } }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { profile: mapKlaviyoProfile(await readKlaviyoData(response)) },
  }),
  outputs: {
    profile: {
      type: 'json',
      description: 'The created profile',
      properties: KLAVIYO_PROFILE_PROPERTIES,
    },
  },
}
