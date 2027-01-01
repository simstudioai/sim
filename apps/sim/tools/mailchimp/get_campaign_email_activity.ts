import { toBooleanFromInput } from '@sim/utils/coerce'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetCampaignEmailActivityParams {
  apiKey: string
  campaignId: string
  since?: string
  filterBots?: boolean | string
  count?: string
  offset?: string
}

export interface MailchimpGetCampaignEmailActivityResponse {
  success: boolean
  output: {
    emails: Record<string, unknown>[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetCampaignEmailActivityTool: ToolConfig<
  MailchimpGetCampaignEmailActivityParams,
  MailchimpGetCampaignEmailActivityResponse
> = {
  id: 'mailchimp_get_campaign_email_activity',
  name: 'Get Mailchimp Campaign Email Activity',
  description: 'List each recipient of a sent campaign with their opens, clicks, and bounces',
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
    since: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only activity after this time, ISO 8601 (e.g., "2024-01-01T00:00:00Z")',
    },
    filterBots: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Leave out activity Mailchimp flags as bot traffic',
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
          `/reports/${safeUrlPathSegment(params.campaignId, 'campaignId')}/email-activity`
        ),
        {
          since: params.since,
          filter_bots: toBooleanFromInput(params.filterBots) ? 'true' : undefined,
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
    const emails = data.emails ?? []
    return {
      success: true,
      output: {
        emails,
        total_items: data.total_items ?? emails.length,
        total_returned: emails.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Get Mailchimp Campaign Email Activity',
      properties: {
        emails: {
          type: 'array',
          description: 'Recipients on this page',
          items: {
            type: 'object',
            properties: {
              email_address: {
                type: 'string',
                description: 'Recipient email address',
                optional: true,
              },
              email_id: {
                type: 'string',
                description: 'MD5 hash of the recipient email address',
                optional: true,
              },
              list_id: { type: 'string', description: 'Audience ID', optional: true },
              activity: {
                type: 'json',
                description:
                  'Interactions ([{action, type, timestamp, url, ip}]); action is open, click, or bounce',
                optional: true,
              },
            },
          },
        },
        total_items: { type: 'number', description: 'Total number of recipients' },
        total_returned: { type: 'number', description: 'Number of items in this response' },
      },
    },
  },
}
