import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type {
  KlaviyoCancelCampaignSendParams,
  KlaviyoCancelCampaignSendResponse,
} from '@/tools/klaviyo/types'
import { KLAVIYO_OAUTH, klaviyoHeaders, klaviyoTrimmed, klaviyoUrl } from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/cancel_campaign_send */
export const klaviyoCancelCampaignSendTool: ToolConfig<
  KlaviyoCancelCampaignSendParams,
  KlaviyoCancelCampaignSendResponse
> = {
  id: 'klaviyo_cancel_campaign_send',
  name: 'Klaviyo Cancel Campaign Send',
  description:
    'Stop a Klaviyo campaign that is sending: cancel it permanently, or revert it to a draft.',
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
      description: 'ID of the campaign that is sending',
    },
    action: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'cancel to cancel the campaign permanently, or revert to set it back to draft',
    },
  },
  request: {
    url: (params) =>
      klaviyoUrl(`/campaign-send-jobs/${safeUrlPathSegment(params.campaignId, 'campaignId')}`),
    method: 'PATCH',
    headers: (params) => klaviyoHeaders(params.accessToken),
    body: (params) => ({
      data: {
        type: 'campaign-send-job',
        id: klaviyoTrimmed(params.campaignId),
        attributes: { action: klaviyoTrimmed(params.action) },
      },
    }),
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      campaignId: klaviyoTrimmed(params?.campaignId),
      action: klaviyoTrimmed(params?.action),
    },
  }),
  outputs: {
    campaignId: { type: 'string', description: 'ID of the campaign' },
    action: { type: 'string', description: 'The action taken: cancel or revert' },
  },
}
