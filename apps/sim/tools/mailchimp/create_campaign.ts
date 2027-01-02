import {
  buildCampaignOptions,
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpCampaign,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpCreateCampaignParams {
  apiKey: string
  campaignType: string
  campaignSettings: string
  recipients?: string
  variateSettings?: string
  rssOptions?: string
  tracking?: string
}

export interface MailchimpCreateCampaignResponse {
  success: boolean
  output: {
    campaign: MailchimpCampaign
    campaign_id: string
    success: boolean
  }
}

export const mailchimpCreateCampaignTool: ToolConfig<
  MailchimpCreateCampaignParams,
  MailchimpCreateCampaignResponse
> = {
  id: 'mailchimp_create_campaign',
  name: 'Create Campaign in Mailchimp',
  description: 'Create a new campaign in Mailchimp',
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
    campaignType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Campaign type: "regular", "plaintext", "absplit", "rss", or "variate"',
    },
    campaignSettings: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON object of campaign settings (e.g., {"subject_line": "Newsletter", "from_name": "Acme", "reply_to": "news@acme.com"})',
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
    url: (params) => buildMailchimpUrl(params.apiKey, '/campaigns'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      type: params.campaignType,
      ...buildCampaignOptions(params),
    }),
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
      description: 'Created campaign data',
      properties: {
        campaign: { type: 'json', description: 'Created campaign object' },
        campaign_id: { type: 'string', description: 'Created campaign ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
