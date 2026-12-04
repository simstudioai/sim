import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  BrickTrackSearchProductsParams,
  BrickTrackSearchProductsResponse,
  BrickTrackSearchResult,
} from '@/tools/bricktrack/types'
import { BRICKTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES } from '@/tools/bricktrack/types'
import type { ToolConfig } from '@/tools/types'

/** Reads a `BrickTrackSearchResult` from an untyped BrickTrack API payload. */
function mapBrickTrackSearchResult(value: unknown): BrickTrackSearchResult | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    setNumber: toStringOrNull(record.set_number),
    title: toStringOrNull(record.title),
    image: toStringOrNull(record.image),
    currency: toStringOrNull(record.currency),
    rating: toNumberOrNull(record.rating),
    reviewsCount: toNumberOrNull(record.reviews_count),
  }
}

export const bricktrackSearchProductsTool: ToolConfig<
  BrickTrackSearchProductsParams,
  BrickTrackSearchProductsResponse
> = {
  id: 'bricktrack_search_products',
  name: 'BrickTrack Search Products',
  description:
    'Search LEGO sets and get matching sets with their set number, title, rating and review count.',
  version: '1.0.0',
  effect: 'read',

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search terms (e.g., "Millennium Falcon")',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'LEGO store, e.g. com for lego.com/en-us (defaults to "com")',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'BrickTrack API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.bricktrack.dev/api/v1/search')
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
          .map(mapBrickTrackSearchResult)
          .filter((item): item is BrickTrackSearchResult => item !== null),
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Products found on LEGO',
      optional: true,
      items: { type: 'object', properties: BRICKTRACK_SEARCH_RESULT_OUTPUT_PROPERTIES },
    },
  },
}
