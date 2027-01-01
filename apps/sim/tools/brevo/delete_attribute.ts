import {
  ATTRIBUTE_ID_PARAMS,
  ATTRIBUTE_RESULT_OUTPUTS,
  attributeResult,
  attributeUrl,
} from '@/tools/brevo/attribute_params'
import type { BrevoAttributeIdParams, BrevoAttributeResponse } from '@/tools/brevo/types'
import { BREVO_AUTH_PARAMS, BREVO_OAUTH, brevoHeaders } from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/delete-attribute */
export const brevoDeleteAttributeTool: ToolConfig<BrevoAttributeIdParams, BrevoAttributeResponse> =
  {
    id: 'brevo_delete_attribute',
    name: 'Brevo Delete Attribute',
    description: 'Permanently delete a contact attribute.',
    version: '1.0.0',
    effect: 'write',
    oauth: BREVO_OAUTH,
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    params: { ...BREVO_AUTH_PARAMS, ...ATTRIBUTE_ID_PARAMS },
    request: {
      url: (params) => attributeUrl(params),
      method: 'DELETE',
      headers: brevoHeaders,
    },
    transformResponse: async (_response, params) => ({
      success: true,
      output: attributeResult(params),
    }),
    outputs: ATTRIBUTE_RESULT_OUTPUTS,
  }
