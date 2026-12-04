import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WaltrackSearchProductsParams,
  WaltrackSearchProductsResponse,
  WaltrackSearchResult,
} from '@/tools/waltrack/types'
import { WALTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES } from '@/tools/waltrack/types'

/** Reads a `WaltrackSearchResult` from an untyped Waltrack API payload. */
function mapWaltrackSearchResult(value: unknown): WaltrackSearchResult | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    itemId: toStringOrNull(record.item_id),
    title: toStringOrNull(record.title),
    image: toStringOrNull(record.image),
    price: toNumberOrNull(record.price),
    currency: toStringOrNull(record.currency),
    rating: toNumberOrNull(record.rating),
    reviewsCount: toNumberOrNull(record.reviews_count),
  }
}

export const waltrackSearchProductsTool: ToolConfig<
  WaltrackSearchProductsParams,
  WaltrackSearchProductsResponse
> = {
  id: 'waltrack_search_products',
  name: 'Waltrack Search Products',
  description:
    'Search Walmart and get matching products with their item ID, title, price, rating and review count.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search terms (e.g., "air fryer")',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Waltrack API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.waltrack.dev/api/v1/search')
      url.searchParams.set('query', params.query.trim())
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
          .map(mapWaltrackSearchResult)
          .filter((item): item is WaltrackSearchResult => item !== null),
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Products found on Walmart',
      optional: true,
      items: { type: 'object', properties: WALTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES },
    },
  },
}
