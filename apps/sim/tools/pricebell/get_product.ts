import { toBooleanOrNull, toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  PriceBellGetProductParams,
  PriceBellGetProductResponse,
  PriceBellPricePoint,
} from '@/tools/pricebell/types'
import {
  PRICEBELL_PRICE_POINT_OUTPUT_PROPERTIES,
  PRICEBELL_PRODUCT_OUTPUT_PROPERTIES,
} from '@/tools/pricebell/types'
import { mapPriceBellPricePoint, mapPriceBellProduct } from '@/tools/pricebell/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const pricebellGetProductTool: ToolConfig<
  PriceBellGetProductParams,
  PriceBellGetProductResponse
> = {
  id: 'pricebell_get_product',
  name: 'PriceBell Get Tracked Product',
  description:
    'Get a tracked Google Shopping product with its latest price, alert settings and price history.',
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
      description: 'PriceBell API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        `https://www.pricebell.dev/api/v1/products/${safeUrlPathSegment(params.productId, 'productId')}`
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
        ...mapPriceBellProduct(data),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapPriceBellPricePoint)
          .filter((item): item is PriceBellPricePoint => item !== null),
      },
    }
  },

  outputs: {
    ...PRICEBELL_PRODUCT_OUTPUT_PROPERTIES,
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
      items: { type: 'object', properties: PRICEBELL_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
