import { toBooleanFromInput } from '@sim/utils/coerce'
import {
  ATTRIBUTE_ID_PARAMS,
  ATTRIBUTE_RESULT_OUTPUTS,
  ATTRIBUTE_VALUE_PARAMS,
  attributeResult,
  attributeUrl,
  attributeValueBody,
} from '@/tools/brevo/attribute_params'
import type { BrevoAttributeResponse, BrevoCreateAttributeParams } from '@/tools/brevo/types'
import { BREVO_AUTH_PARAMS, BREVO_OAUTH, brevoBody, brevoJsonHeaders } from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/create-attribute */
export const brevoCreateAttributeTool: ToolConfig<
  BrevoCreateAttributeParams,
  BrevoAttributeResponse
> = {
  id: 'brevo_create_attribute',
  name: 'Brevo Create Attribute',
  description:
    'Create a contact attribute. Normal, transactional and category attributes take a type; category attributes take their values; calculated and global attributes take a value formula.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    ...ATTRIBUTE_ID_PARAMS,
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Type for normal or transactional attributes: text, date, float, boolean, id (transactional only), multiple-choice or user (normal only). Category attributes always use category',
    },
    ...ATTRIBUTE_VALUE_PARAMS,
    isRecurring: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the attribute is recurring (calculated and global attributes only)',
    },
  },
  request: {
    url: (params) => attributeUrl(params),
    method: 'POST',
    headers: brevoJsonHeaders,
    body: (params) => {
      const category = String(params.attributeCategory ?? '').trim()
      const computed = category === 'calculated' || category === 'global'
      const { value, enumeration, multiCategoryOptions } = attributeValueBody(params)
      return brevoBody({
        type: computed ? undefined : category === 'category' ? 'category' : params.type?.trim(),
        value: computed ? value : undefined,
        isRecurring: computed ? toBooleanFromInput(params.isRecurring) : undefined,
        enumeration: category === 'category' ? enumeration : undefined,
        multiCategoryOptions: category === 'normal' ? multiCategoryOptions : undefined,
      })
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: attributeResult(params),
  }),
  outputs: ATTRIBUTE_RESULT_OUTPUTS,
}
