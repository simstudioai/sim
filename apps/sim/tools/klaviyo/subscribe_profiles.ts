import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM, KLAVIYO_CONSENT_PROFILE_PARAMS } from '@/tools/klaviyo/params'
import type { KlaviyoAcceptedResponse, KlaviyoSubscribeProfilesParams } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoConsentProfileEntries,
  klaviyoConsentProfiles,
  klaviyoHeaders,
  klaviyoListRelationship,
  klaviyoOptionalText,
  klaviyoUrl,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** Bulk subscribe accepts at most 1,000 profiles per call. */
const MAX_PROFILES = 1000

/** @see https://developers.klaviyo.com/en/reference/bulk_subscribe_profiles */
export const klaviyoSubscribeProfilesTool: ToolConfig<
  KlaviyoSubscribeProfilesParams,
  KlaviyoAcceptedResponse
> = {
  id: 'klaviyo_subscribe_profiles',
  name: 'Klaviyo Subscribe Profiles',
  description:
    'Subscribe up to 1,000 profiles to email marketing, SMS marketing, or transactional SMS, optionally adding them to a list. A list with double opt-in sends a confirmation message first. Also removes unsubscribe, spam report, and manual suppressions. Runs as an asynchronous job.',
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
        'Channels to subscribe: email_marketing, sms_marketing, sms_transactional, as an array or comma-separated list. Defaults to email marketing for profiles with an email and SMS marketing for profiles with a phone number.',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "List to add the subscribed profiles to. Without it, the account's default opt-in setting applies.",
    },
    customSource: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom source or method detail stored on the consent records',
    },
    historicalImport: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Import consent collected in the past: skips double opt-in and "Added to list" flows. Requires Consented At.',
    },
    consentedAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When consent was collected, in ISO 8601 (must be in the past). Only for a historical import.',
    },
  },
  request: {
    url: () => klaviyoUrl('/profile-subscription-bulk-create-jobs'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => {
      const profiles = klaviyoConsentProfiles(params)
      if (profiles.length > MAX_PROFILES) {
        throw new Error(`Subscribe accepts at most ${MAX_PROFILES} profiles per request`)
      }
      const consentedAt = klaviyoOptionalText(params.consentedAt)
      if (consentedAt && params.historicalImport !== true) {
        throw new Error('Consented At is only allowed for a historical import')
      }
      if (params.historicalImport === true && !consentedAt) {
        throw new Error('A historical import requires Consented At')
      }
      const consent = {
        consent: 'SUBSCRIBED',
        ...(consentedAt ? { consented_at: consentedAt } : {}),
      }
      const customSource = klaviyoOptionalText(params.customSource)
      const relationships = klaviyoListRelationship(params.listId)
      return {
        data: {
          type: 'profile-subscription-bulk-create-job',
          attributes: {
            ...(customSource ? { custom_source: customSource } : {}),
            ...(params.historicalImport !== undefined
              ? { historical_import: params.historicalImport }
              : {}),
            profiles: {
              data: klaviyoConsentProfileEntries(profiles, params.channels, consent),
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
      description: 'Klaviyo accepted the subscribe job; it runs asynchronously',
    },
  },
}
