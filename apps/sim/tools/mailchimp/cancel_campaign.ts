import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpCancelCampaignParams {
  apiKey: string
  campaignId: string
}

export interface MailchimpCancelCampaignResponse {
  success: boolean
  output: {
    success: boolean
  }
}

export const mailchimpCancelCampaignTool: ToolConfig<
  MailchimpCancelCampaignParams,
  MailchimpCancelCampaignResponse
> = {
  id: 'mailchimp_cancel_campaign',
  name: 'Cancel Mailchimp Campaign Send',
  description:
    'Cancel a regular or plain-text campaign after sending starts, before every recipient gets it (requires Mailchimp Pro)',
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
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/actions/cancel-send`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async () => ({ success: true, output: { success: true } }),

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Cancel confirmation',
      properties: {
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
