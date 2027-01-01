import { toArray, toRecord } from '@sim/utils/object'
import { BREVO_ATTRIBUTE_PROPERTIES } from '@/tools/brevo/outputs'
import type { BrevoAttributesResponse, BrevoAuthParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  BREVO_READ,
  brevoUrl,
  pickBrevo,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/get-attributes */
export const brevoListAttributesTool: ToolConfig<BrevoAuthParams, BrevoAttributesResponse> = {
  id: 'brevo_list_attributes',
  name: 'Brevo List Attributes',
  description:
    'List every contact attribute in the account with its category, type, and the values or options it allows.',
  version: '1.0.0',
  effect: 'read',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: { ...BREVO_AUTH_PARAMS },
  request: { ...BREVO_READ, url: () => brevoUrl('/contacts/attributes') },
  transformResponse: async (response) => ({
    success: true,
    output: {
      attributes: toArray(toRecord(await response.json()).attributes).map((attribute) =>
        pickBrevo(attribute, BREVO_ATTRIBUTE_PROPERTIES)
      ),
    },
  }),
  outputs: {
    attributes: {
      type: 'array',
      description: 'Contact attributes',
      items: { type: 'object', properties: BREVO_ATTRIBUTE_PROPERTIES },
    },
  },
}
