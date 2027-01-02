import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export interface MailchimpCreateTemplateParams {
  apiKey: string
  templateName: string
  templateHtml: string
  folderId?: string
}

export interface MailchimpCreateTemplateResponse {
  success: boolean
  output: {
    template: any
    template_id: string
    success: boolean
  }
}

export const mailchimpCreateTemplateTool: ToolConfig<
  MailchimpCreateTemplateParams,
  MailchimpCreateTemplateResponse
> = {
  id: 'mailchimp_create_template',
  name: 'Create Template in Mailchimp',
  description: 'Create a new template in Mailchimp',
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
    templateName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the template (e.g., "Monthly Newsletter")',
    },
    templateHtml: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The HTML content for the template',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the template folder to put the template in',
    },
  },

  request: {
    url: (params) => buildMailchimpUrl(params.apiKey, '/templates'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      name: params.templateName,
      html: params.templateHtml,
      ...(params.folderId ? { folder_id: params.folderId } : {}),
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        template: data,
        template_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Created template data',
      properties: {
        template: { type: 'json', description: 'Created template object' },
        template_id: { type: 'string', description: 'Created template ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
