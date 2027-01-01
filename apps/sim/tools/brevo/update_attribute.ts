import {
  ATTRIBUTE_ID_PARAMS,
  ATTRIBUTE_RESULT_OUTPUTS,
  ATTRIBUTE_VALUE_PARAMS,
  attributeResult,
  attributeUrl,
  attributeValueBody,
} from '@/tools/brevo/attribute_params'
import type { BrevoAttributeFieldParams, BrevoAttributeResponse } from '@/tools/brevo/types'
import { BREVO_AUTH_PARAMS, BREVO_OAUTH, brevoBody, brevoJsonHeaders } from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** Transactional attributes cannot be updated. */
const UPDATABLE_CATEGORIES = new Set(['normal', 'category', 'calculated', 'global'])

/** https://developers.brevo.com/reference/update-attribute */
export const brevoUpdateAttributeTool: ToolConfig<
  BrevoAttributeFieldParams,
  BrevoAttributeResponse
> = {
  id: 'brevo_update_attribute',
  name: 'Brevo Update Attribute',
  description:
    'Update a contact attribute: the values of a category attribute, the formula of a calculated or global attribute, or the options of a multiple-choice attribute.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    ...ATTRIBUTE_ID_PARAMS,
    attributeCategory: {
      ...ATTRIBUTE_ID_PARAMS.attributeCategory,
      description: 'Attribute category: normal, category, calculated or global',
    },
    ...ATTRIBUTE_VALUE_PARAMS,
  },
  request: {
    url: (params) => attributeUrl(params, UPDATABLE_CATEGORIES),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => {
      const category = String(params.attributeCategory ?? '').trim()
      const { value, enumeration, multiCategoryOptions } = attributeValueBody(params)
      const body = brevoBody({
        value: category === 'calculated' || category === 'global' ? value : undefined,
        enumeration: category === 'category' ? enumeration : undefined,
        multiCategoryOptions: category === 'normal' ? multiCategoryOptions : undefined,
      })
      if (Object.keys(body).length === 0) {
        throw new Error('Give a value, enumeration or multiCategoryOptions to update')
      }
      return body
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: attributeResult(params),
  }),
  outputs: ATTRIBUTE_RESULT_OUTPUTS,
}
