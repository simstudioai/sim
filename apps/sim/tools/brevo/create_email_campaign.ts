import { CAMPAIGN_FIELD_PARAMS, campaignFieldsBody } from '@/tools/brevo/campaign_fields'
import type { BrevoCreateCampaignParams, BrevoCreatedResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoJsonHeaders,
  brevoUrl,
  createdId,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/create-email-campaign */
export const brevoCreateEmailCampaignTool: ToolConfig<
  BrevoCreateCampaignParams,
  BrevoCreatedResponse
> = {
  id: 'brevo_create_email_campaign',
  name: 'Brevo Create Email Campaign',
  description:
    'Create an email campaign for lists or segments from HTML, an HTML URL or an active template. It stays a draft unless a send time is given; send it with Send Email Campaign Now.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Campaign name',
    },
    ...CAMPAIGN_FIELD_PARAMS,
    subject: {
      ...CAMPAIGN_FIELD_PARAMS.subject,
      description: 'Subject. Required unless A/B testing is on',
    },
    htmlContent: {
      ...CAMPAIGN_FIELD_PARAMS.htmlContent,
      description:
        'HTML body, over 10 characters and under 1 MB. Give one of htmlContent, htmlUrl or templateId',
    },
    templateId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of an active transactional template whose content to copy',
    },
  },
  request: {
    url: () => brevoUrl('/emailCampaigns'),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => {
      const templateId = parseIntegerParam(params.templateId, 'templateId', { min: 1 })
      const body: Record<string, unknown> = {
        name: params.name,
        ...campaignFieldsBody(params),
        templateId,
      }
      if (!body.sender) throw new Error('Give a senderEmail or senderId')
      const contentSources = [body.htmlContent, body.htmlUrl, templateId].filter(
        (source) => source !== undefined
      )
      if (contentSources.length !== 1) {
        throw new Error('Give exactly one of htmlContent, htmlUrl or templateId')
      }
      return body
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { id: await createdId(response) },
  }),
  outputs: {
    id: { type: 'number', description: 'ID of the new campaign', nullable: true },
  },
}
