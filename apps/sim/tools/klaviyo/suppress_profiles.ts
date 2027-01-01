import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_BULK_JOB_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoBulkJobResponse, KlaviyoSuppressionParams } from '@/tools/klaviyo/types'
import {
  buildKlaviyoSuppressionJob,
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoUrl,
  mapKlaviyoBulkJob,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/bulk_suppress_profiles */
export const klaviyoSuppressProfilesTool: ToolConfig<
  KlaviyoSuppressionParams,
  KlaviyoBulkJobResponse
> = {
  id: 'klaviyo_suppress_profiles',
  name: 'Klaviyo Suppress Profiles',
  description:
    'Suppress profiles from email marketing by email address (up to 100), or every current member of a list or segment. Suppressed profiles get no email marketing whatever their consent. Runs as an asynchronous job.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    emails: {
      type: 'array',
      items: { type: 'string' },
      required: false,
      visibility: 'user-or-llm',
      description:
        'Email addresses, as an array or comma-separated list (at most 100). Give only one of emails, list, or segment.',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Suppress every current member of this list',
    },
    segmentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Suppress every current member of this segment',
    },
  },
  request: {
    url: () => klaviyoUrl('/profile-suppression-bulk-create-jobs'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => buildKlaviyoSuppressionJob('profile-suppression-bulk-create-job', params),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { job: mapKlaviyoBulkJob(await readKlaviyoData(response)) },
  }),
  outputs: {
    job: {
      type: 'json',
      description: 'The suppress job',
      properties: KLAVIYO_BULK_JOB_PROPERTIES,
    },
  },
}
