import { BREVO_TEMPLATE_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoTemplateIdParams, BrevoTemplateResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoSegment,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-smtp-template */
export const brevoGetTemplateTool: ToolConfig<BrevoTemplateIdParams, BrevoTemplateResponse> = {
  id: 'brevo_get_template',
  name: 'Brevo Get Template',
  description:
    'Get a transactional email template by its numeric ID or custom ID, with its subject, sender, status and HTML.',
  version: '1.0.0',
  effect: 'read',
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
  },
  request: {
    ...BREVO_READ,
    url: (params) => brevoUrl(`/smtp/templates/${brevoSegment(params.templateId, 'templateId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { template: pickBrevo(await response.json(), BREVO_TEMPLATE_PROPERTIES) },
  }),
  outputs: {
    template: {
      type: 'json',
      description: 'The template',
      properties: BREVO_TEMPLATE_PROPERTIES,
    },
  },
}
