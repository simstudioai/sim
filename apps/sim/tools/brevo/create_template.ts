import { TEMPLATE_FIELD_PARAMS, templateFieldsBody } from '@/tools/brevo/template_params'
import type { BrevoCreatedResponse, BrevoCreateTemplateParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoJsonHeaders,
  brevoUrl,
  createdId,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/create-smtp-template */
export const brevoCreateTemplateTool: ToolConfig<BrevoCreateTemplateParams, BrevoCreatedResponse> =
  {
    id: 'brevo_create_template',
    name: 'Brevo Create Template',
    description:
      'Create a transactional email template from HTML or an HTML URL. New templates are inactive unless Active is set.',
    version: '1.0.0',
    effect: 'write',
    oauth: BREVO_OAUTH,
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    params: {
      ...BREVO_AUTH_PARAMS,
      templateName: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Template name',
      },
      subject: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Subject',
      },
      ...TEMPLATE_FIELD_PARAMS,
    },
    request: {
      url: () => brevoUrl('/smtp/templates'),
      method: 'POST',
      headers: brevoJsonHeaders,
      body: (params) => {
        const body = brevoBody(templateFieldsBody(params))
        if (!body.sender) throw new Error('Give a senderEmail or senderId')
        if (!body.htmlContent && !body.htmlUrl) throw new Error('Give htmlContent or htmlUrl')
        return body
      },
    },
    transformResponse: async (response) => ({
      success: true,
      output: { id: await createdId(response) },
    }),
    outputs: {
      id: { type: 'number', description: 'ID of the new template', nullable: true },
    },
  }
