import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetCampaignUnsubscribesParams {
  apiKey: string
  campaignId: string
  count?: string
  offset?: string
}

export interface MailchimpGetCampaignUnsubscribesResponse {
  success: boolean
  output: {
    unsubscribes: Record<string, unknown>[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetCampaignUnsubscribesTool: ToolConfig<
  MailchimpGetCampaignUnsubscribesParams,
  MailchimpGetCampaignUnsubscribesResponse
> = {
  id: 'mailchimp_get_campaign_unsubscribes',
  name: 'Get Mailchimp Campaign Unsubscribes',
  description: 'List the members who unsubscribed from a sent campaign, with their reasons',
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
    count: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (default: 10, max: 1000)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to skip for pagination',
    },
  },

  request: {
    url: (params) =>
      withQuery(
        buildMailchimpUrl(
          params.apiKey,
          `/reports/${safeUrlPathSegment(params.campaignId, 'campaignId')}/unsubscribed`
        ),
        {
          count: params.count,
          offset: params.offset,
        }
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const unsubscribes = data.unsubscribes ?? []
    return {
      success: true,
      output: {
        unsubscribes,
        total_items: data.total_items ?? unsubscribes.length,
        total_returned: unsubscribes.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Get Mailchimp Campaign Unsubscribes',
      properties: {
        unsubscribes: {
          type: 'array',
          description: 'Unsubscribes on this page',
          items: {
            type: 'object',
            properties: {
              email_address: { type: 'string', description: 'Email address', optional: true },
              email_id: {
                type: 'string',
                description: 'MD5 hash of the email address',
                optional: true,
              },
              timestamp: {
                type: 'string',
                description: 'When the member unsubscribed (ISO 8601)',
                optional: true,
              },
              reason: {
                type: 'string',
                description: 'Reason the member gave, if any',
                optional: true,
              },
              list_id: { type: 'string', description: 'Audience ID', optional: true },
              merge_fields: { type: 'json', description: 'Merge field values', optional: true },
            },
          },
        },
        total_items: { type: 'number', description: 'Total number of unsubscribes' },
        total_returned: { type: 'number', description: 'Number of items in this response' },
      },
    },
  },
}
