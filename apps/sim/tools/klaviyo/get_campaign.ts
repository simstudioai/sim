import { ErrorExtractorId } from '@/tools/error-extractors'
import { KLAVIYO_CAMPAIGN_PROPERTIES } from '@/tools/klaviyo/outputs'
import { KLAVIYO_ACCESS_TOKEN_PARAM } from '@/tools/klaviyo/params'
import type { KlaviyoCampaignIdParams, KlaviyoCampaignResponse } from '@/tools/klaviyo/types'
import {
  KLAVIYO_OAUTH,
  KLAVIYO_READ,
  klaviyoUrl,
  mapKlaviyoCampaign,
  readKlaviyoData,
} from '@/tools/klaviyo/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** @see https://developers.klaviyo.com/en/reference/get_campaign */
export const klaviyoGetCampaignTool: ToolConfig<KlaviyoCampaignIdParams, KlaviyoCampaignResponse> =
  {
    id: 'klaviyo_get_campaign',
    name: 'Klaviyo Get Campaign',
    description:
      'Get a Klaviyo campaign by ID with its send settings and the IDs of its messages, audiences, and tags.',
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
        description: 'Klaviyo campaign ID',
      },
    },
    request: {
      url: (params) =>
        klaviyoUrl(`/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}`),
      ...KLAVIYO_READ,
    },
    transformResponse: async (response) => ({
      success: true,
      output: { campaign: mapKlaviyoCampaign(await readKlaviyoData(response)) },
    }),
    outputs: {
      campaign: {
        type: 'json',
        description: 'The campaign',
        properties: KLAVIYO_CAMPAIGN_PROPERTIES,
      },
    },
  }
