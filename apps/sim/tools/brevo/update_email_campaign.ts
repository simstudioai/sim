import { toBooleanFromInput } from '@sim/utils/coerce'
import {
  CAMPAIGN_ID_OUTPUTS,
  CAMPAIGN_ID_PARAM,
  campaignIdResult,
} from '@/tools/brevo/campaign_action'
import { CAMPAIGN_FIELD_PARAMS, campaignFieldsBody } from '@/tools/brevo/campaign_fields'
import type { BrevoCampaignIdResponse, BrevoUpdateCampaignParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoId,
  brevoJsonHeaders,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/update-email-campaign */
export const brevoUpdateEmailCampaignTool: ToolConfig<
  BrevoUpdateCampaignParams,
  BrevoCampaignIdResponse
> = {
  id: 'brevo_update_email_campaign',
  name: 'Brevo Update Email Campaign',
  description:
    'Update a draft or scheduled email campaign: its name, subject, sender, content, recipients, send time or A/B test. Only the fields given change.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    campaignId: CAMPAIGN_ID_PARAM,
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New campaign name',
    },
    ...CAMPAIGN_FIELD_PARAMS,
    recurring: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Trigger campaigns only: let a contact receive the campaign more than once (default false)',
    },
  },
  request: {
    url: (params) => brevoUrl(`/emailCampaigns/${brevoId(params.campaignId, 'campaignId')}`),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => {
      const body = brevoBody({
        name: params.name?.trim(),
        ...campaignFieldsBody(params),
        recurring: toBooleanFromInput(params.recurring),
      })
      if (Object.keys(body).length === 0) throw new Error('Give at least one field to update')
      return body
    },
  },
  transformResponse: campaignIdResult,
  outputs: CAMPAIGN_ID_OUTPUTS,
}
