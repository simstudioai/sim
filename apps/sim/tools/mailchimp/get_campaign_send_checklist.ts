import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetCampaignSendChecklistParams {
  apiKey: string
  campaignId: string
}

export interface MailchimpGetCampaignSendChecklistResponse {
  success: boolean
  output: {
    is_ready: boolean
    items: Record<string, unknown>[]
  }
}

export const mailchimpGetCampaignSendChecklistTool: ToolConfig<
  MailchimpGetCampaignSendChecklistParams,
  MailchimpGetCampaignSendChecklistResponse
> = {
  id: 'mailchimp_get_campaign_send_checklist',
  name: 'Get Mailchimp Campaign Send Checklist',
  description: 'Check whether a campaign is ready to send and list the problems to fix first',
  version: '1.0.0',
  effect: 'read',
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
        `/campaigns/${safeUrlPathSegment(params.campaignId, 'campaignId')}/send-checklist`
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: { is_ready: data.is_ready === true, items: data.items ?? [] },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Send checklist',
      properties: {
        is_ready: { type: 'boolean', description: 'Whether the campaign is ready to send' },
        items: {
          type: 'array',
          description: 'Checklist items to review before sending',
          items: {
            type: 'object',
            properties: {
              id: { type: 'number', description: 'Item ID', optional: true },
              type: {
                type: 'string',
                description: 'Item type: "success", "warning", or "error"',
                optional: true,
              },
              heading: { type: 'string', description: 'Item heading', optional: true },
              details: { type: 'string', description: 'Item details', optional: true },
            },
          },
        },
      },
    },
  },
}
