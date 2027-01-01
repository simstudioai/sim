import type { MailchimpTemplate } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpGetTemplatesParams {
  apiKey: string
  templateType?: string
  count?: string
  offset?: string
}

export interface MailchimpGetTemplatesResponse {
  success: boolean
  output: {
    templates: MailchimpTemplate[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetTemplatesTool: ToolConfig<
  MailchimpGetTemplatesParams,
  MailchimpGetTemplatesResponse
> = {
  id: 'mailchimp_get_templates',
  name: 'Get Templates from Mailchimp',
  description: 'Retrieve a list of templates from Mailchimp',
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
    templateType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only templates of this type (e.g., "user" for your own templates)',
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
      withQuery(buildMailchimpUrl(params.apiKey, '/templates'), {
        type: params.templateType,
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
    const templates = data.templates || []

    return {
      success: true,
      output: {
        templates,
        total_items: data.total_items || templates.length,
        total_returned: templates.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the templates were successfully retrieved' },
    output: {
      type: 'object',
      description: 'Templates data',
      properties: {
        templates: { type: 'json', description: 'Array of template objects' },
        total_items: { type: 'number', description: 'Total number of templates' },
        total_returned: {
          type: 'number',
          description: 'Number of templates returned in this response',
        },
      },
    },
  },
}
