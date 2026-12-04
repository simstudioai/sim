import { toBooleanOrNull, toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BrickTrackGetProductParams,
  BrickTrackGetProductResponse,
  BrickTrackPricePoint,
} from '@/tools/bricktrack/types'
import {
  BRICKTRACK_PRICE_POINT_OUTPUT_PROPERTIES,
  BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES,
} from '@/tools/bricktrack/types'
import { mapBrickTrackPricePoint, mapBrickTrackProduct } from '@/tools/bricktrack/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bricktrackGetProductTool: ToolConfig<
  BrickTrackGetProductParams,
  BrickTrackGetProductResponse
> = {
  id: 'bricktrack_get_product',
  name: 'BrickTrack Get Tracked Product',
  description: 'Get a tracked LEGO set with its latest price, alert settings and price history.',
  version: '1.0.0',
  effect: 'read',

  params: {
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the tracked product, returned when it was added',
    },
    days: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Days of history to return (defaults to 90; the free plan reads the last 30)',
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
      const url = new URL(
        `https://www.bricktrack.dev/api/v1/products/${safeUrlPathSegment(params.productId, 'productId')}`
      )
      if (params.days != null) url.searchParams.set('days', String(params.days))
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
        ...mapBrickTrackProduct(data),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapBrickTrackPricePoint)
          .filter((item): item is BrickTrackPricePoint => item !== null),
      },
    }
  },

  outputs: {
    ...BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES,
    historyDays: {
      type: 'number',
      description: 'Days the history covers',
      optional: true,
    },
    historyLimited: {
      type: 'boolean',
      description: "true when the period asked for was cut to the free plan's 30 days",
      optional: true,
    },
    history: {
      type: 'array',
      description: 'Prices read over the period, oldest first',
      optional: true,
      items: { type: 'object', properties: BRICKTRACK_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
