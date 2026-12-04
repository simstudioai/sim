import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WatchlogSearchProductsParams,
  WatchlogSearchProductsResponse,
  WatchlogSearchResult,
} from '@/tools/watchlog/types'
import { WATCHLOG_SEARCH_RESULT_OUTPUT_PROPERTIES } from '@/tools/watchlog/types'

/** Reads a `WatchlogSearchResult` from an untyped Watchlog API payload. */
function mapWatchlogSearchResult(value: unknown): WatchlogSearchResult | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    watchId: toStringOrNull(record.watch_id),
    title: toStringOrNull(record.title),
    image: toStringOrNull(record.image),
    price: toNumberOrNull(record.price),
    currency: toStringOrNull(record.currency),
  }
}

export const watchlogSearchProductsTool: ToolConfig<
  WatchlogSearchProductsParams,
  WatchlogSearchProductsResponse
> = {
  id: 'watchlog_search_products',
  name: 'Watchlog Search Products',
  description:
    'Search watches by brand, model or reference and get matching models and listings with their reference number and lowest asking price.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search terms (e.g., "Rolex Submariner")',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Currency of the prices: com (USD), eu (EUR), co.uk (GBP) (defaults to "com")',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Watchlog API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.watchlog.dev/api/v1/search')
      url.searchParams.set('query', params.query.trim())
      if (params.marketplace?.trim()) url.searchParams.set('marketplace', params.marketplace.trim())
      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        results: toArray(data.results)
          .map(mapWatchlogSearchResult)
          .filter((item): item is WatchlogSearchResult => item !== null),
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Products found on the watch market',
      optional: true,
      items: { type: 'object', properties: WATCHLOG_SEARCH_RESULT_OUTPUT_PROPERTIES },
    },
  },
}
