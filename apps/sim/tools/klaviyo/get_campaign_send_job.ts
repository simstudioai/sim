import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCampaignIdParams, KlaviyoCampaignSendJobResponse } from '@/tools/klaviyo/types'
import { KLAVIYO_OAUTH, KLAVIYO_READ, klaviyoUrl, readKlaviyoData } from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_campaign_send_job */
export const klaviyoGetCampaignSendJobTool: ToolConfig<
  KlaviyoCampaignIdParams,
  KlaviyoCampaignSendJobResponse
> = {
  id: 'klaviyo_get_campaign_send_job',
  name: 'Klaviyo Get Campaign Send Job',
  description: 'Check the status of a Klaviyo campaign send started with Send Campaign.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the campaign being sent (the send job has the same ID)',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/campaign-send-jobs/${safeUrlPathSegment(params.campaignId, 'campaignId')}`),
    ...KLAVIYO_READ,
  },
  transformResponse: async (response) => {
    const job = toRecord(await readKlaviyoData(response))
    return {
      success: true,
      output: {
        campaignId: toStringOrNull(job.id),
        status: toStringOrNull(toRecord(job.attributes).status),
      },
    }
  },
  outputs: {
    campaignId: { type: 'string', description: 'ID of the campaign being sent', nullable: true },
    status: {
      type: 'string',
      description: 'Send job status: queued, processing, complete, or cancelled',
      nullable: true,
    },
  },
}
