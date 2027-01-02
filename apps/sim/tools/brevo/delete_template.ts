import type { BrevoTemplateIdParams, BrevoTemplateIdResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoHeaders,
  brevoId,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/delete-smtp-template */
export const brevoDeleteTemplateTool: ToolConfig<BrevoTemplateIdParams, BrevoTemplateIdResponse> = {
  id: 'brevo_delete_template',
  name: 'Brevo Delete Template',
  description:
    'Permanently delete an inactive transactional email template. Deactivate an active template with Update Template first.',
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
      description: 'Numeric template ID',
    },
  },
  request: {
    url: (params) => brevoUrl(`/smtp/templates/${brevoId(params.templateId, 'templateId')}`),
    method: 'DELETE',
    headers: brevoHeaders,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { templateId: String(params?.templateId ?? '').trim() },
  }),
  outputs: {
    templateId: { type: 'string', description: 'ID of the deleted template' },
  },
}
