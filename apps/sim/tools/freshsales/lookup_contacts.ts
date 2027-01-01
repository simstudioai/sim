import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import type {
  FreshsalesLookupContactsParams,
  FreshsalesLookupContactsResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesLookupContactsTool: ToolConfig<
  FreshsalesLookupContactsParams,
  FreshsalesLookupContactsResponse
> = {
  id: 'freshsales_lookup_contacts',
  name: 'Freshsales Lookup Contacts',
  description:
    'Find contacts whose email, name or custom field exactly matches a value, such as every contact with one email address.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Exact value to match, such as jane@acme.com',
    },
    field: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Field to match: email, name, or the internal name of a text, number, dropdown or radio custom field, such as cf_region',
    },
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) => {
      const query = params.query?.trim()
      const field = params.field?.trim()
      if (!query) throw new Error('query is required')
      if (!field || !/^[a-z][a-z0-9_]*$/.test(field)) {
        throw new Error('field must be email, name or a custom field name such as cf_region')
      }
      return freshsalesUrl(params.domain, '/lookup', { q: query, f: field, entities: 'contact' })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        contacts: toArray(toRecord(data.contacts).contacts).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_CONTACT_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    contacts: {
      type: 'array',
      description: 'Contacts that match exactly',
      items: { type: 'object', properties: FRESHSALES_CONTACT_PROPERTIES },
    },
  },
}
