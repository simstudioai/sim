import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCampaignIdParams, KlaviyoCampaignSendJobResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  klaviyoHeaders,
  klaviyoTrimmed,
  klaviyoUrl,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://developers.klaviyo.com/en/reference/send_campaign */
export const klaviyoSendCampaignTool: ToolConfig<
  KlaviyoCampaignIdParams,
  KlaviyoCampaignSendJobResponse
> = {
  id: 'klaviyo_send_campaign',
  name: 'Klaviyo Send Campaign',
  description:
    'Send a Klaviyo campaign to its audience now. This delivers real messages to recipients; the send runs asynchronously, so check it with Get Campaign Send Job.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TWITTER_ERRORS,
  oauth: KLAVIYO_OAUTH,
  params: {
    ...KLAVIYO_ACCESS_TOKEN_PARAM,
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the campaign to send',
    },
  },
  request: {
    url: () => klaviyoUrl('/campaign-send-jobs'),
    method: 'POST',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => ({
      data: { type: 'campaign-send-job', id: klaviyoTrimmed(params.campaignId) },
    }),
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
