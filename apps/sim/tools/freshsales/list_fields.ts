import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_FIELD_PROPERTIES } from '@/tools/freshsales/outputs'
import type { FreshsalesFieldsResponse, FreshsalesListFieldsParams } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

const FIELD_ENTITIES = ['contacts', 'sales_accounts', 'deals', 'sales_activities'] as const

export const freshsalesListFieldsTool: ToolConfig<
  FreshsalesListFieldsParams,
  FreshsalesFieldsResponse
> = {
  id: 'freshsales_list_fields',
  name: 'Freshsales List Fields',
  description:
    'List the fields of contacts, accounts, deals or sales activities, with internal names for custom fields and the choices of dropdowns.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    entityType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Whose fields to list: contacts, sales_accounts, deals or sales_activities',
    },
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) => {
      const entity = FIELD_ENTITIES.find((name) => name === params.entityType?.trim())
      if (!entity) throw new Error(`entityType must be one of: ${FIELD_ENTITIES.join(', ')}`)
      return freshsalesUrl(params.domain, `/settings/${entity}/fields`)
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        fields: toArray(data.fields).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_FIELD_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    fields: {
      type: 'array',
      description: 'Fields in the form',
      items: { type: 'object', properties: FRESHSALES_FIELD_PROPERTIES },
    },
  },
}
