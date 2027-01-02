import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_PROFILE_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM, KLAVIYO_PROFILE_WRITE_PARAMS } from '@/tools/klaviyo/params'
import type {
  KlaviyoCreateOrUpdateProfileParams,
  KlaviyoCreateOrUpdateProfileResponse,
} from '@/tools/klaviyo/types'
import {
  buildKlaviyoProfileAttributes,
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoOptionalText,
  klaviyoUrl,
  mapKlaviyoProfile,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/create_or_update_profile */
export const klaviyoCreateOrUpdateProfileTool: ToolConfig<
  KlaviyoCreateOrUpdateProfileParams,
  KlaviyoCreateOrUpdateProfileResponse
> = {
  id: 'klaviyo_create_or_update_profile',
  name: 'Klaviyo Create or Update Profile',
  description:
    'Create a Klaviyo profile, or update the one matching the given ID, email, phone number, or external ID. Only the fields you set change. This does not subscribe the profile to marketing.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    profileId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of an existing profile to update',
    },
    ...KLAVIYO_PROFILE_WRITE_PARAMS,
  },
  request: {
    url: () => klaviyoUrl('/profile-import'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const profileId = klaviyoOptionalText(params.profileId)
      return {
        data: {
          type: 'profile',
          ...(profileId ? { id: profileId } : {}),
          attributes: buildKlaviyoProfileAttributes(params),
        },
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      profile: mapKlaviyoProfile(await readKlaviyoData(response)),
      created: response.status === 201,
    },
  }),
  outputs: {
    profile: {
      type: 'json',
      description: 'The created or updated profile',
      properties: KLAVIYO_PROFILE_PROPERTIES,
    },
    created: {
      type: 'boolean',
      description: 'True when a new profile was created, false when an existing one was updated',
    },
  },
}
