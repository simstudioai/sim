import { IDENTIFIER_TYPE_PARAM, identifierTypeQuery } from '@/tools/brevo/contact_params'
import type {
  BrevoContactIdentifierParams,
  BrevoContactIdentifierResponse,
} from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoHeaders,
  brevoSegment,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/delete-contact */
export const brevoDeleteContactTool: ToolConfig<
  BrevoContactIdentifierParams,
  BrevoContactIdentifierResponse
> = {
  id: 'brevo_delete_contact',
  name: 'Brevo Delete Contact',
  description: 'Permanently delete a contact by email address, contact ID, ext_id or phone number.',
  version: '1.0.0',
  effect: 'write',
  oauth: BREVO_OAUTH,
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  params: {
    ...BREVO_AUTH_PARAMS,
    identifier: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Email address, contact ID, ext_id, or SMS, WhatsApp or landline number of the contact',
    },
    identifierType: IDENTIFIER_TYPE_PARAM,
  },
  request: {
    url: (params) =>
      brevoUrl(`/contacts/${brevoSegment(params.identifier, 'identifier')}`, {
        identifierType: identifierTypeQuery(params.identifierType),
      }),
    method: 'DELETE',
    headers: brevoHeaders,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { identifier: String(params?.identifier ?? '').trim() },
  }),
  outputs: {
    identifier: { type: 'string', description: 'Identifier of the deleted contact' },
  },
}
