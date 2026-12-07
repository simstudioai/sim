import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  PriceBellSearchProductsParams,
  PriceBellSearchProductsResponse,
  PriceBellSearchResult,
} from '@/tools/pricebell/types'
import { PRICEBELL_SEARCH_RESULT_OUTPUT_PROPERTIES } from '@/tools/pricebell/types'
import type { ToolConfig } from '@/tools/types'

/** Reads a `PriceBellSearchResult` from an untyped PriceBell API payload. */
function mapPriceBellSearchResult(value: unknown): PriceBellSearchResult | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    googleProductId: toStringOrNull(record.google_product_id),
    title: toStringOrNull(record.title),
    image: toStringOrNull(record.image),
    price: toNumberOrNull(record.price),
    currency: toStringOrNull(record.currency),
    rating: toNumberOrNull(record.rating),
    reviewsCount: toNumberOrNull(record.reviews_count),
  }
}

export const pricebellSearchProductsTool: ToolConfig<
  PriceBellSearchProductsParams,
  PriceBellSearchProductsResponse
> = {
  id: 'pricebell_search_products',
  name: 'PriceBell Search Products',
  description:
    'Search Google Shopping in one country and get matching products with their product ID, title, price, rating and review count.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search terms (e.g., "airpods pro")',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Google Shopping country, as a two-letter code: us (default), gb, fr, de, ca, au and 27 more; prices are in its currency',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'PriceBell API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.pricebell.dev/api/v1/search')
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
          .map(mapPriceBellSearchResult)
          .filter((item): item is PriceBellSearchResult => item !== null),
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Products found on Google Shopping',
      optional: true,
      items: { type: 'object', properties: PRICEBELL_SEARCH_RESULT_OUTPUT_PROPERTIES },
    },
  },
}
