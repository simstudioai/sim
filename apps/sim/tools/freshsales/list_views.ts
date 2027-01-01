import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSALES_VIEW_PROPERTIES } from '@/tools/freshsales/outputs'
import type { FreshsalesListViewsParams, FreshsalesViewsResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

const VIEW_ENTITIES = ['contacts', 'sales_accounts', 'deals'] as const

export const freshsalesListViewsTool: ToolConfig<
  FreshsalesListViewsParams,
  FreshsalesViewsResponse
> = {
  id: 'freshsales_list_views',
  name: 'Freshsales List Views',
  description:
    'List the saved views of contacts, accounts or deals, such as All Contacts or Open Deals, to get the view ID the List tools need.',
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
      description: 'Whose views to list: contacts, sales_accounts or deals',
    },
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) => {
      const entity = VIEW_ENTITIES.find((name) => name === params.entityType?.trim())
      if (!entity) throw new Error(`entityType must be one of: ${VIEW_ENTITIES.join(', ')}`)
      return freshsalesUrl(params.domain, `/${entity}/filters`)
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        views: toArray(data.filters).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_VIEW_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    views: {
      type: 'array',
      description: 'Views you can list records from',
      items: { type: 'object', properties: FRESHSALES_VIEW_PROPERTIES },
    },
  },
}
