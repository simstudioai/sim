import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM, KLAVIYO_CONSENT_PROFILE_PARAMS } from '@/tools/klaviyo/params'
import type {
  KlaviyoAcceptedResponse,
  KlaviyoUnsubscribeProfilesParams,
} from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoConsentProfileEntries,
  klaviyoConsentProfiles,
  klaviyoHeaders,
  klaviyoListRelationship,
  klaviyoUrl,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** Bulk unsubscribe accepts at most 100 profiles per call. */
const MAX_PROFILES = 100

/** @see https://developers.klaviyo.com/en/reference/bulk_unsubscribe_profiles */
export const klaviyoUnsubscribeProfilesTool: ToolConfig<
  KlaviyoUnsubscribeProfilesParams,
  KlaviyoAcceptedResponse
> = {
  id: 'klaviyo_unsubscribe_profiles',
  name: 'Klaviyo Unsubscribe Profiles',
  description:
    'Unsubscribe up to 100 profiles from email marketing, SMS marketing, or transactional SMS. Profiles not in the given list are unsubscribed globally, so check list membership first. To take someone off a list without changing consent, use Remove Profiles from List. Runs as an asynchronous job.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    ...KLAVIYO_CONSENT_PROFILE_PARAMS,
    channels: {
      type: 'array',
      items: { type: 'string' },
      required: false,
      visibility: 'user-or-llm',
      description:
        'Channels to unsubscribe: email_marketing, sms_marketing, sms_transactional, as an array or comma-separated list. Defaults to email marketing for profiles with an email and SMS marketing for profiles with a phone number.',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'List to unsubscribe the profiles from',
    },
  },
  request: {
    url: () => klaviyoUrl('/profile-subscription-bulk-delete-jobs'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const profiles = klaviyoConsentProfiles(params)
      if (profiles.length > MAX_PROFILES) {
        throw new Error(`Unsubscribe accepts at most ${MAX_PROFILES} profiles per request`)
      }
      const relationships = klaviyoListRelationship(params.listId)
      return {
        data: {
          type: 'profile-subscription-bulk-delete-job',
          attributes: {
            profiles: {
              data: klaviyoConsentProfileEntries(profiles, params.channels, {
                consent: 'UNSUBSCRIBED',
              }),
            },
          },
          ...(relationships ? { relationships } : {}),
        },
      }
    },
  },
  transformResponse: async () => ({ success: true, output: { accepted: true } }),
  outputs: {
    accepted: {
      type: 'boolean',
      description: 'Klaviyo accepted the unsubscribe job; it runs asynchronously',
    },
  },
}
