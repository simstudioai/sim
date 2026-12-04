import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  ZalTrackSearchProductsParams,
  ZalTrackSearchProductsResponse,
  ZalTrackSearchResult,
} from '@/tools/zaltrack/types'
import { ZALTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES } from '@/tools/zaltrack/types'

/** Reads a `ZalTrackSearchResult` from an untyped ZalTrack API payload. */
function mapZalTrackSearchResult(value: unknown): ZalTrackSearchResult | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    articleId: toStringOrNull(record.article_id),
    title: toStringOrNull(record.title),
    image: toStringOrNull(record.image),
    price: toNumberOrNull(record.price),
    currency: toStringOrNull(record.currency),
    rating: toNumberOrNull(record.rating),
    reviewsCount: toNumberOrNull(record.reviews_count),
  }
}

export const zaltrackSearchProductsTool: ToolConfig<
  ZalTrackSearchProductsParams,
  ZalTrackSearchProductsResponse
> = {
  id: 'zaltrack_search_products',
  name: 'ZalTrack Search Products',
  description:
    'Search a Zalando store and get matching articles with their article reference, title, price, rating and review count.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search terms (e.g., "running shoes")',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zalando store, e.g. de for zalando.de (defaults to "de")',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'ZalTrack API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.zaltrack.dev/api/v1/search')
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
          .map(mapZalTrackSearchResult)
          .filter((item): item is ZalTrackSearchResult => item !== null),
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Products found on Zalando',
      optional: true,
      items: { type: 'object', properties: ZALTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES },
    },
  },
}
