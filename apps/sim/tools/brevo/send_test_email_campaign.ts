import {
  CAMPAIGN_ID_OUTPUTS,
  CAMPAIGN_ID_PARAM,
  campaignIdResult,
} from '@/tools/brevo/campaign_action'
import type { BrevoCampaignIdResponse, BrevoSendTestCampaignParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoId,
  brevoJsonHeaders,
  brevoList,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/send-test-email */
export const brevoSendTestEmailCampaignTool: ToolConfig<
  BrevoSendTestCampaignParams,
  BrevoCampaignIdResponse
> = {
  id: 'brevo_send_test_email_campaign',
  name: 'Brevo Send Test Email Campaign',
  description:
    'Send a test of an email campaign to up to 50 addresses (100 on Enterprise), or to the whole test list when none are given. Brevo limits test sends per day.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    campaignId: CAMPAIGN_ID_PARAM,
    emailTo: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Email addresses to send the test to, comma-separated. Leave empty for the test list',
    },
  },
  request: {
    url: (params) =>
      brevoUrl(`/emailCampaigns/${brevoId(params.campaignId, 'campaignId')}/sendTest`),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => ({ emailTo: brevoList(params.emailTo, 'emailTo') ?? [] }),
  },
  transformResponse: campaignIdResult,
  outputs: CAMPAIGN_ID_OUTPUTS,
}
