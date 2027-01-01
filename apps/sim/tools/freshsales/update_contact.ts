import { toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_CONTACT_PARAMS,
  freshsalesContactBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type {
  FreshsalesContactResponse,
  FreshsalesUpdateContactParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateContactTool: ToolConfig<
  FreshsalesUpdateContactParams,
  FreshsalesContactResponse
> = {
  id: 'freshsales_update_contact',
  name: 'Freshsales Update Contact',
  description: 'Update a contact. Only the fields given change.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    contactId: recordIdParam('ID of the contact to update'),
    ...FRESHSALES_CONTACT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/contacts/${freshsalesId(params.contactId, 'contactId')}`),
    method: 'PUT',
    body: (params) => ({ contact: requireChanges(freshsalesContactBody(params)) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { contact: mapFreshworksFields(data.contact, FRESHSALES_CONTACT_PROPERTIES) },
    }
  },
  outputs: {
    contact: {
      type: 'object',
      description: 'The updated contact',
      properties: FRESHSALES_CONTACT_PROPERTIES,
    },
  },
}
