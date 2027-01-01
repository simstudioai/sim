import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpCampaign,
  withQuery,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpGetCampaignsParams {
  apiKey: string
  campaignType?: string
  status?: string
  listId?: string
  sinceSendTime?: string
  beforeSendTime?: string
  sinceCreateTime?: string
  beforeCreateTime?: string
  sortField?: string
  sortDir?: string
  count?: string
  offset?: string
}

export interface MailchimpGetCampaignsResponse {
  success: boolean
  output: {
    campaigns: MailchimpCampaign[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetCampaignsTool: ToolConfig<
  MailchimpGetCampaignsParams,
  MailchimpGetCampaignsResponse
> = {
  id: 'mailchimp_get_campaigns',
  name: 'Get Campaigns from Mailchimp',
  description: 'Retrieve a list of campaigns from Mailchimp',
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
        'Filter by campaign type: "regular", "plaintext", "absplit", "rss", or "variate"',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by status: "save", "paused", "schedule", "sending", or "sent"',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only campaigns sent to this audience ID',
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
    sinceCreateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns created after this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    beforeCreateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only campaigns created before this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    sortField: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by "create_time" or "send_time"',
    },
    sortDir: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort direction: "ASC" or "DESC"',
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
      withQuery(buildMailchimpUrl(params.apiKey, '/campaigns'), {
        type: params.campaignType,
        status: params.status,
        list_id: params.listId,
        since_send_time: params.sinceSendTime,
        before_send_time: params.beforeSendTime,
        since_create_time: params.sinceCreateTime,
        before_create_time: params.beforeCreateTime,
        sort_field: params.sortField,
        sort_dir: params.sortDir,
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
    const campaigns = data.campaigns || []

    return {
      success: true,
      output: {
        campaigns,
        total_items: data.total_items || campaigns.length,
        total_returned: campaigns.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the campaigns were successfully retrieved' },
    output: {
      type: 'object',
      description: 'Campaigns data',
      properties: {
        campaigns: { type: 'json', description: 'Array of campaign objects' },
        total_items: { type: 'number', description: 'Total number of campaigns' },
        total_returned: {
          type: 'number',
          description: 'Number of campaigns returned in this response',
        },
      },
    },
  },
}
