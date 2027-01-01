import type { MailchimpTemplate } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetTemplateParams {
  apiKey: string
  templateId: string
}

export interface MailchimpGetTemplateResponse {
  success: boolean
  output: {
    template: MailchimpTemplate
    template_id: string
  }
}

export const mailchimpGetTemplateTool: ToolConfig<
  MailchimpGetTemplateParams,
  MailchimpGetTemplateResponse
> = {
  id: 'mailchimp_get_template',
  name: 'Get Template from Mailchimp',
  description: 'Retrieve details of a specific template from Mailchimp',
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
    templateId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the template (e.g., "12345")',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/templates/${safeUrlPathSegment(params.templateId, 'templateId')}`
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        template: data,
        template_id: data.id,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the template was successfully retrieved' },
    output: {
      type: 'object',
      description: 'Template data',
      properties: {
        template: { type: 'json', description: 'Template object' },
        template_id: { type: 'string', description: 'The unique ID of the template' },
      },
    },
  },
}
