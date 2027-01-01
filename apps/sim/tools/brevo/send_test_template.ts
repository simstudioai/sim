import type { BrevoSendTestTemplateParams, BrevoTemplateIdResponse } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoId,
  brevoJsonHeaders,
  brevoList,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/send-test-template */
export const brevoSendTestTemplateTool: ToolConfig<
  BrevoSendTestTemplateParams,
  BrevoTemplateIdResponse
> = {
  id: 'brevo_send_test_template',
  name: 'Brevo Send Test Template',
  description:
    'Send a test email of a transactional template to the given addresses, or to the whole test list when none are given. Brevo limits test sends per day.',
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
    emailTo: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Email addresses to send the test to, comma-separated. Leave empty for the test list',
    },
  },
  request: {
    url: (params) =>
      brevoUrl(`/smtp/templates/${brevoId(params.templateId, 'templateId')}/sendTest`),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => ({ emailTo: brevoList(params.emailTo, 'emailTo') ?? [] }),
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { templateId: String(params?.templateId ?? '').trim() },
  }),
  outputs: {
    templateId: { type: 'string', description: 'ID of the tested template' },
  },
}
