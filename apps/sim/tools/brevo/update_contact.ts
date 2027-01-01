import {
  CONTACT_FIELD_PARAMS,
  contactFieldsBody,
  IDENTIFIER_TYPE_PARAM,
  identifierTypeQuery,
} from '@/tools/brevo/contact_params'
import type { BrevoContactIdentifierResponse, BrevoUpdateContactParams } from '@/tools/brevo/types'
import {
  BREVO_AUTH_PARAMS,
  BREVO_OAUTH,
  brevoBody,
  brevoIdList,
  brevoJsonHeaders,
  brevoSegment,
  brevoUrl,
} from '@/tools/brevo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** https://developers.brevo.com/reference/update-contact */
export const brevoUpdateContactTool: ToolConfig<
  BrevoUpdateContactParams,
  BrevoContactIdentifierResponse
> = {
  id: 'brevo_update_contact',
  name: 'Brevo Update Contact',
  description:
    'Update a contact: change attributes (pass EMAIL or SMS in attributes to change them), add it to or remove it from lists, and block or allow email and SMS campaigns.',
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
      description: 'Email address, contact ID, SMS number or ext_id of the contact',
    },
    identifierType: IDENTIFIER_TYPE_PARAM,
    ...CONTACT_FIELD_PARAMS,
    unlinkListIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IDs of the lists to remove the contact from, comma-separated',
    },
  },
  request: {
    url: (params) =>
      brevoUrl(`/contacts/${brevoSegment(params.identifier, 'identifier')}`, {
        identifierType: identifierTypeQuery(params.identifierType),
      }),
    method: 'PUT',
    headers: brevoJsonHeaders,
    body: (params) => {
      const body = brevoBody({
        ...contactFieldsBody(params),
        unlinkListIds: brevoIdList(params.unlinkListIds, 'unlinkListIds'),
      })
      if (Object.keys(body).every((field) => field === 'forceMerge')) {
        throw new Error('Give at least one field to update')
      }
      return body
    },
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { identifier: String(params?.identifier ?? '').trim() },
  }),
  outputs: {
    identifier: { type: 'string', description: 'Identifier of the updated contact' },
  },
}
