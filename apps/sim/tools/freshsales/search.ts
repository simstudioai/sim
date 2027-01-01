import { toArray } from '@sim/utils/object'
import { FRESHSALES_SEARCH_RESULT_PROPERTIES } from '@/tools/freshsales/outputs'
import type { FreshsalesSearchParams, FreshsalesSearchResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesList,
  freshsalesNumber,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

const MAX_RESULTS = 100

export const freshsalesSearchTool: ToolConfig<FreshsalesSearchParams, FreshsalesSearchResponse> = {
  id: 'freshsales_search',
  name: 'Freshsales Search',
  description:
    'Search contacts, accounts, deals and users by name or email. Returns up to 100 matches with their type and ID.',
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
      description: 'Text to search for in names and email addresses',
    },
    entities: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'What to search, comma-separated: contact, sales_account, deal, user, or a custom module name',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Most results to return, from 1 to 100 (default 10)',
    },
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) => {
      const query = params.query?.trim()
      if (!query) throw new Error('query is required')
      const entities = freshsalesList(params.entities, 'entities')
      if (!entities) throw new Error('entities is required')
      const perPage = freshsalesNumber(params.perPage, 'perPage')
      if (
        perPage !== undefined &&
        (!Number.isSafeInteger(perPage) || perPage < 1 || perPage > MAX_RESULTS)
      ) {
        throw new Error(`perPage must be from 1 to ${MAX_RESULTS}`)
      }
      return freshsalesUrl(params.domain, '/search', {
        q: query,
        include: entities.join(','),
        per_page: perPage,
      })
    },
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return {
      success: true,
      output: {
        results: toArray(data).map((entry) =>
          mapFreshworksFields(entry, FRESHSALES_SEARCH_RESULT_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    results: {
      type: 'array',
      description: 'Matching records; type says which kind each is',
      items: { type: 'object', properties: FRESHSALES_SEARCH_RESULT_PROPERTIES },
    },
  },
}
