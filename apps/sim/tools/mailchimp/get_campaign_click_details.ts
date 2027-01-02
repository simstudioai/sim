import { toBooleanFromInput } from '@sim/utils/coerce'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetCampaignClickDetailsParams {
  apiKey: string
  campaignId: string
  sortField?: string
  sortDir?: string
  filterBots?: boolean | string
  count?: string
  offset?: string
}

export interface MailchimpGetCampaignClickDetailsResponse {
  success: boolean
  output: {
    urls_clicked: Record<string, unknown>[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetCampaignClickDetailsTool: ToolConfig<
  MailchimpGetCampaignClickDetailsParams,
  MailchimpGetCampaignClickDetailsResponse
> = {
  id: 'mailchimp_get_campaign_click_details',
  name: 'Get Mailchimp Campaign Click Details',
  description: 'List the links in a sent campaign with their total and unique clicks',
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
    sortField: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by "total_clicks" or "unique_clicks"',
    },
    sortDir: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort direction: "ASC" or "DESC"',
    },
    filterBots: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Leave out clicks Mailchimp flags as bot traffic',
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
          `/reports/${safeUrlPathSegment(params.campaignId, 'campaignId')}/click-details`
        ),
        {
          sort_field: params.sortField,
          sort_dir: params.sortDir,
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
    const urls_clicked = data.urls_clicked ?? []
    return {
      success: true,
      output: {
        urls_clicked,
        total_items: data.total_items ?? urls_clicked.length,
        total_returned: urls_clicked.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Get Mailchimp Campaign Click Details',
      properties: {
        urls_clicked: {
          type: 'array',
          description: 'Links on this page',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Link ID' },
              url: { type: 'string', description: 'Link URL', optional: true },
              total_clicks: { type: 'number', description: 'Total clicks', optional: true },
              unique_clicks: { type: 'number', description: 'Unique clicks', optional: true },
              click_percentage: {
                type: 'number',
                description: 'Share of all clicks in the campaign',
                optional: true,
              },
              unique_click_percentage: {
                type: 'number',
                description: 'Share of all unique clicks in the campaign',
                optional: true,
              },
              last_click: {
                type: 'string',
                description: 'Time of the last click (ISO 8601)',
                optional: true,
              },
            },
          },
        },
        total_items: { type: 'number', description: 'Total number of links' },
        total_returned: { type: 'number', description: 'Number of items in this response' },
      },
    },
  },
}
