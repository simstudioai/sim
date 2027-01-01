import {
  CAMPAIGN_ID_OUTPUTS,
  CAMPAIGN_ID_PARAM,
  campaignIdResult,
} from '@/tools/brevo/campaign_action'
import type { BrevoCampaignIdParams, BrevoCampaignIdResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoHeaders,
  brevoId,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/delete-email-campaign */
export const brevoDeleteEmailCampaignTool: ToolConfig<
  BrevoCampaignIdParams,
  BrevoCampaignIdResponse
> = {
  id: 'brevo_delete_email_campaign',
  name: 'Brevo Delete Email Campaign',
  description: 'Delete an email campaign that has not been scheduled.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: { ...BREVO_AUTH_PARAMS, campaignId: CAMPAIGN_ID_PARAM },
  request: {
    url: (params) => brevoUrl(`/emailCampaigns/${brevoId(params.campaignId, 'campaignId')}`),
    method: 'DELETE',
    headers: brevoHeaders,
  },
  transformResponse: campaignIdResult,
  outputs: CAMPAIGN_ID_OUTPUTS,
}
