import { toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_CONTACT_PARAMS, freshsalesContactBody } from '@/tools/freshsales/params'
import type {
  FreshsalesContactResponse,
  FreshsalesCreateContactParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateContactTool: ToolConfig<
  FreshsalesCreateContactParams,
  FreshsalesContactResponse
> = {
  id: 'freshsales_create_contact',
  name: 'Freshsales Create Contact',
  description:
    'Create a contact. Freshsales needs an email, a mobile number or an external ID to identify them.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...FRESHSALES_CONTACT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/contacts'),
    method: 'POST',
    body: (params) => ({ contact: freshsalesContactBody(params) }),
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
      description: 'The new contact',
      properties: FRESHSALES_CONTACT_PROPERTIES,
    },
  },
}
