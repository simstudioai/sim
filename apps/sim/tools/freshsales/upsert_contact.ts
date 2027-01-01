import { toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_CONTACT_PARAMS,
  FRESHSALES_UPSERT_PARAMS,
  freshsalesContactBody,
  freshsalesUniqueIdentifier,
} from '@/tools/freshsales/params'
import type {
  FreshsalesUpsertContactParams,
  FreshsalesUpsertContactResponse,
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

export const freshsalesUpsertContactTool: ToolConfig<
  FreshsalesUpsertContactParams,
  FreshsalesUpsertContactResponse
> = {
  id: 'freshsales_upsert_contact',
  name: 'Freshsales Upsert Contact',
  description:
    'Update the contact whose uniqueField matches uniqueValue, or create it when none does.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...FRESHSALES_UPSERT_PARAMS,
    ...FRESHSALES_CONTACT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/contacts/upsert'),
    method: 'POST',
    body: (params) => ({
      unique_identifier: freshsalesUniqueIdentifier(params),
      contact: freshsalesContactBody(params),
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        contact: mapFreshworksFields(data.contact, FRESHSALES_CONTACT_PROPERTIES),
        created: response.status === 201,
      },
    }
  },
  outputs: {
    contact: {
      type: 'object',
      description: 'The created or updated contact',
      properties: FRESHSALES_CONTACT_PROPERTIES,
    },
    created: {
      type: 'boolean',
      description: 'True when a new contact was created, false when one was updated',
    },
  },
}
