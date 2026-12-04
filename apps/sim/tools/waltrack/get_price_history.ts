import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WaltrackGetPriceHistoryParams,
  WaltrackGetPriceHistoryResponse,
  WaltrackPricePoint,
} from '@/tools/waltrack/types'
import { WALTRACK_PRICE_POINT_OUTPUT_PROPERTIES } from '@/tools/waltrack/types'
import { mapWaltrackPricePoint } from '@/tools/waltrack/utils'

export const waltrackGetPriceHistoryTool: ToolConfig<
  WaltrackGetPriceHistoryParams,
  WaltrackGetPriceHistoryResponse
> = {
  id: 'waltrack_get_price_history',
  name: 'Waltrack Get Price History',
  description:
    'Get every price read for a Walmart product over a period, oldest first, with its lowest, highest and average price. The product does not have to be tracked.',
  version: '1.0.0',
  effect: 'read',

  params: {
    itemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Walmart item ID (the number at the end of a walmart.com/ip/ link) (e.g., "17835006350")',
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
      const url = new URL('https://www.waltrack.dev/api/v1/history')
      url.searchParams.set('item_id', params.itemId.trim())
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
        itemId: toStringOrNull(data.item_id),
        marketplace: toStringOrNull(data.marketplace),
        currency: toStringOrNull(data.currency),
        lowestPrice: toNumberOrNull(data.lowest_price),
        highestPrice: toNumberOrNull(data.highest_price),
        averagePrice: toNumberOrNull(data.average_price),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapWaltrackPricePoint)
          .filter((item): item is WaltrackPricePoint => item !== null),
      },
    }
  },

  outputs: {
    itemId: {
      type: 'string',
      description: 'Walmart item ID (the number at the end of a walmart.com/ip/ link)',
      optional: true,
    },
    marketplace: {
      type: 'string',
      description: 'Walmart store',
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
      items: { type: 'object', properties: WALTRACK_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
