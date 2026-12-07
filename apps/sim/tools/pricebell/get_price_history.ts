import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  PriceBellGetPriceHistoryParams,
  PriceBellGetPriceHistoryResponse,
  PriceBellPricePoint,
} from '@/tools/pricebell/types'
import { PRICEBELL_PRICE_POINT_OUTPUT_PROPERTIES } from '@/tools/pricebell/types'
import { mapPriceBellPricePoint } from '@/tools/pricebell/utils'
import type { ToolConfig } from '@/tools/types'

export const pricebellGetPriceHistoryTool: ToolConfig<
  PriceBellGetPriceHistoryParams,
  PriceBellGetPriceHistoryResponse
> = {
  id: 'pricebell_get_price_history',
  name: 'PriceBell Get Price History',
  description:
    'Get every price read for a Google Shopping product in one country over a period, oldest first, with its lowest, highest and average price. The product does not have to be tracked.',
  version: '1.0.0',
  effect: 'read',

  params: {
    googleProductId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Google Shopping product ID (the number after catalogid: in a Google Shopping link) (e.g., "6883422599141817139")',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Google Shopping country, as a two-letter code: us (default), gb, fr, de, ca, au and 27 more; prices are in its currency',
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
      const url = new URL('https://www.pricebell.dev/api/v1/history')
      url.searchParams.set('google_product_id', params.googleProductId.trim())
      if (params.marketplace?.trim()) url.searchParams.set('marketplace', params.marketplace.trim())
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
        googleProductId: toStringOrNull(data.google_product_id),
        marketplace: toStringOrNull(data.marketplace),
        currency: toStringOrNull(data.currency),
        lowestPrice: toNumberOrNull(data.lowest_price),
        highestPrice: toNumberOrNull(data.highest_price),
        averagePrice: toNumberOrNull(data.average_price),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapPriceBellPricePoint)
          .filter((item): item is PriceBellPricePoint => item !== null),
      },
    }
  },

  outputs: {
    googleProductId: {
      type: 'string',
      description:
        'Google Shopping product ID (the number after catalogid: in a Google Shopping link)',
      optional: true,
    },
    marketplace: {
      type: 'string',
      description: 'Google Shopping country',
      optional: true,
    },
    currency: {
      type: 'string',
      description: 'ISO 4217 code of the marketplace',
      optional: true,
    },
    lowestPrice: {
      type: 'number',
      description: 'Lowest price of the period',
      optional: true,
    },
    highestPrice: {
      type: 'number',
      description: 'Highest price of the period',
      optional: true,
    },
    averagePrice: {
      type: 'number',
      description: "Average of the period's prices",
      optional: true,
    },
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
