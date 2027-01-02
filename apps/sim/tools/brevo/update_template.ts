import { TEMPLATE_FIELD_PARAMS, templateFieldsBody } from '@/tools/brevo/template_params'
import type { BrevoTemplateIdResponse, BrevoUpdateTemplateParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoJsonHeaders,
  brevoSegment,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/update-smtp-template */
export const brevoUpdateTemplateTool: ToolConfig<
  BrevoUpdateTemplateParams,
  BrevoTemplateIdResponse
> = {
  id: 'brevo_update_template',
  name: 'Brevo Update Template',
  description:
    'Update a transactional email template; only the fields given change. Use it to activate or deactivate a template.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    templateId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Template ID, or the custom template ID set when it was created',
    },
    templateName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New template name',
    },
    subject: { type: 'string', required: false, visibility: 'user-or-llm', description: 'Subject' },
    ...TEMPLATE_FIELD_PARAMS,
  },
  request: {
    url: (params) => brevoUrl(`/smtp/templates/${brevoSegment(params.templateId, 'templateId')}`),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => {
      const body = brevoBody(templateFieldsBody(params))
      if (Object.keys(body).length === 0) throw new Error('Give at least one field to update')
      return body
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { templateId: String(params?.templateId ?? '').trim() },
  }),
  outputs: {
    templateId: { type: 'string', description: 'ID of the updated template' },
  },
}
