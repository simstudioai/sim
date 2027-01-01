import { toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesContactIdParams, FreshsalesContactResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesGetContactTool: ToolConfig<
  FreshsalesContactIdParams,
  FreshsalesContactResponse
> = {
  id: 'freshsales_get_contact',
  name: 'Freshsales Get Contact',
  description: 'Get a contact by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    contactId: recordIdParam('Contact ID'),
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(params.domain, `/contacts/${freshsalesId(params.contactId, 'contactId')}`),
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
      description: 'The contact',
      properties: FRESHSALES_CONTACT_PROPERTIES,
    },
  },
}
