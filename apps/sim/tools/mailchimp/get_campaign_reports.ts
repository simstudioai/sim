import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpCampaignReport,
  withQuery,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpGetCampaignReportsParams {
  apiKey: string
  campaignType?: string
  sinceSendTime?: string
  beforeSendTime?: string
  count?: string
  offset?: string
}

export interface MailchimpGetCampaignReportsResponse {
  success: boolean
  output: {
    reports: MailchimpCampaignReport[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetCampaignReportsTool: ToolConfig<
  MailchimpGetCampaignReportsParams,
  MailchimpGetCampaignReportsResponse
> = {
  id: 'mailchimp_get_campaign_reports',
  name: 'Get Campaign Reports from Mailchimp',
  description: 'Retrieve a list of campaign reports from Mailchimp',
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
    campaignType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only reports for this campaign type: "regular", "plaintext", "absplit", "rss", or "variate"',
    },
    sinceSendTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns sent after this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    beforeSendTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns sent before this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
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
      withQuery(buildMailchimpUrl(params.apiKey, '/reports'), {
        type: params.campaignType,
        since_send_time: params.sinceSendTime,
        before_send_time: params.beforeSendTime,
        count: params.count,
        offset: params.offset,
      }),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const reports = data.reports || []

    return {
      success: true,
      output: {
        reports,
        total_items: data.total_items || reports.length,
        total_returned: reports.length,
      },
    }
  },

  outputs: {
    success: {
      type: 'boolean',
      description: 'Whether the campaign reports were successfully retrieved',
    },
    output: {
      type: 'object',
      description: 'Campaign reports data',
      properties: {
        reports: { type: 'json', description: 'Array of campaign report objects' },
        total_items: { type: 'number', description: 'Total number of reports' },
        total_returned: {
          type: 'number',
          description: 'Number of reports returned in this response',
        },
      },
    },
  },
}
