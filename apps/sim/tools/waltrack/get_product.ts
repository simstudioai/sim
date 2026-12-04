import { toBooleanOrNull, toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  WaltrackGetProductParams,
  WaltrackGetProductResponse,
  WaltrackPricePoint,
} from '@/tools/waltrack/types'
import {
  WALTRACK_PRICE_POINT_OUTPUT_PROPERTIES,
  WALTRACK_PRODUCT_OUTPUT_PROPERTIES,
} from '@/tools/waltrack/types'
import { mapWaltrackPricePoint, mapWaltrackProduct } from '@/tools/waltrack/utils'

export const waltrackGetProductTool: ToolConfig<
  WaltrackGetProductParams,
  WaltrackGetProductResponse
> = {
  id: 'waltrack_get_product',
  name: 'Waltrack Get Tracked Product',
  description:
    'Get a tracked Walmart product with its latest price, alert settings and price history.',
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
      description: 'Waltrack API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        `https://www.waltrack.dev/api/v1/products/${safeUrlPathSegment(params.productId, 'productId')}`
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
        ...mapWaltrackProduct(data),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapWaltrackPricePoint)
          .filter((item): item is WaltrackPricePoint => item !== null),
      },
    }
  },

  outputs: {
    ...WALTRACK_PRODUCT_OUTPUT_PROPERTIES,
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
      items: { type: 'object', properties: WALTRACK_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
