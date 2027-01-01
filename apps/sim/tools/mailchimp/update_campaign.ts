import {
  buildCampaignOptions,
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpCampaign,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateCampaignParams {
  apiKey: string
  campaignId: string
  campaignSettings?: string
  recipients?: string
  variateSettings?: string
  rssOptions?: string
  tracking?: string
}

export interface MailchimpUpdateCampaignResponse {
  success: boolean
  output: {
    campaign: MailchimpCampaign
    campaign_id: string
    success: boolean
  }
}

export const mailchimpUpdateCampaignTool: ToolConfig<
  MailchimpUpdateCampaignParams,
  MailchimpUpdateCampaignResponse
> = {
  id: 'mailchimp_update_campaign',
  name: 'Update Campaign in Mailchimp',
  description: 'Update an existing campaign in Mailchimp',
  version: '1.0.0',
  effect: 'write',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    campaignId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the campaign (e.g., "abc123def4")',
    },
    campaignSettings: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of campaign settings (e.g., {"subject_line": "Newsletter", "from_name": "Acme"})',
    },
    recipients: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of recipients (e.g., {"list_id": "abc123", "segment_opts": {"saved_segment_id": 123}})',
    },
    variateSettings: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of A/B test settings, required for variate campaigns (e.g., {"winner_criteria": "opens", "subject_lines": ["A", "B"]})',
    },
    rssOptions: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of RSS options, required for RSS campaigns (e.g., {"feed_url": "https://example.com/feed", "frequency": "daily"})',
    },
    tracking: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON object of tracking options (e.g., {"opens": true, "html_clicks": true, "text_clicks": false})',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}`
      ),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => buildCampaignOptions(params),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        campaign: data,
        campaign_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated campaign data',
      properties: {
        campaign: { type: 'object', description: 'Updated campaign object' },
        campaign_id: { type: 'string', description: 'Campaign ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
