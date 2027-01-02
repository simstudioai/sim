import type { BrexListTripsParams, BrexListTripsResponse } from '@/tools/brex/types'
import { BREX_TRIP_ITEM_PROPERTIES } from '@/tools/brex/types'
import {
  appendBrexPagination,
  BREX_API_BASE,
  buildBrexHeaders,
  parseBrexJson,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const brexListTripsTool: ToolConfig<BrexListTripsParams, BrexListTripsResponse> = {
  id: 'brex_list_trips',
  name: 'Brex List Trips',
  description: 'List Brex Travel trips, optionally only those updated after a given time',
  version: '1.0.0',
  effect: 'read',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    lastUpdatedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only include trips updated after this ISO 8601 timestamp',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor from a previous response',
    },
    limit: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of trips to return (default 100, max 1000)',
    },
  },

  request: {
    url: (params) => {
      const query = new URLSearchParams()
      if (params.lastUpdatedAfter)
        query.append('last_updated_after', params.lastUpdatedAfter.trim())
      appendBrexPagination(query, params)
      const queryString = query.toString()
      return queryString ? `${BREX_API_BASE}/v1/trips?${queryString}` : `${BREX_API_BASE}/v1/trips`
    },
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return {
      success: true,
      output: {
        items: data.items ?? [],
        nextCursor: data.next_cursor ?? null,
      },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Trips in the Brex account',
      items: { type: 'json', properties: BREX_TRIP_ITEM_PROPERTIES },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for fetching the next page of results',
      optional: true,
    },
  },
}
