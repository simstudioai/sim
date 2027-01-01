import type { MailchimpAutomation } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpGetAutomationsParams {
  apiKey: string
  status?: string
  sinceCreateTime?: string
  beforeCreateTime?: string
  count?: string
  offset?: string
}

export interface MailchimpGetAutomationsResponse {
  success: boolean
  output: {
    automations: MailchimpAutomation[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetAutomationsTool: ToolConfig<
  MailchimpGetAutomationsParams,
  MailchimpGetAutomationsResponse
> = {
  id: 'mailchimp_get_automations',
  name: 'Get Automations from Mailchimp',
  description: 'Retrieve a list of automations from Mailchimp',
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
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only automations with this status: "save", "paused", or "sending"',
    },
    sinceCreateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only automations created after this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    beforeCreateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only automations created before this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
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
      withQuery(buildMailchimpUrl(params.apiKey, '/automations'), {
        status: params.status,
        since_create_time: params.sinceCreateTime,
        before_create_time: params.beforeCreateTime,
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
    const automations = data.automations || []

    return {
      success: true,
      output: {
        automations,
        total_items: data.total_items || automations.length,
        total_returned: automations.length,
      },
    }
  },

  outputs: {
    success: {
      type: 'boolean',
      description: 'Whether the automations were successfully retrieved',
    },
    output: {
      type: 'object',
      description: 'Automations data',
      properties: {
        automations: { type: 'json', description: 'Array of automation objects' },
        total_items: { type: 'number', description: 'Total number of automations' },
        total_returned: {
          type: 'number',
          description: 'Number of automations returned in this response',
        },
      },
    },
  },
}
