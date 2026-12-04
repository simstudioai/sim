import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WatchlogGetPriceHistoryParams,
  WatchlogGetPriceHistoryResponse,
  WatchlogPricePoint,
} from '@/tools/watchlog/types'
import { WATCHLOG_PRICE_POINT_OUTPUT_PROPERTIES } from '@/tools/watchlog/types'
import { mapWatchlogPricePoint } from '@/tools/watchlog/utils'

export const watchlogGetPriceHistoryTool: ToolConfig<
  WatchlogGetPriceHistoryParams,
  WatchlogGetPriceHistoryResponse
> = {
  id: 'watchlog_get_price_history',
  name: 'Watchlog Get Price History',
  description:
    'Get every price read for a watch over a period, oldest first, with its lowest, highest and average price. The product does not have to be tracked.',
  version: '1.0.0',
  effect: 'read',

  params: {
    watchId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "Watch reference number (126610LN), optionally narrowed to a condition and sellers' region (126610LN:used:europe), or listing id (id49860660)",
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Currency of the prices: com (USD), eu (EUR), co.uk (GBP) (defaults to "com")',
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
      description: 'Watchlog API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.watchlog.dev/api/v1/history')
      url.searchParams.set('watch_id', params.watchId.trim())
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
        watchId: toStringOrNull(data.watch_id),
        marketplace: toStringOrNull(data.marketplace),
        currency: toStringOrNull(data.currency),
        lowestPrice: toNumberOrNull(data.lowest_price),
        highestPrice: toNumberOrNull(data.highest_price),
        averagePrice: toNumberOrNull(data.average_price),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapWatchlogPricePoint)
          .filter((item): item is WatchlogPricePoint => item !== null),
      },
    }
  },

  outputs: {
    watchId: {
      type: 'string',
      description:
        "watch reference number (126610LN), optionally narrowed to a condition and sellers' region (126610LN:used:europe), or listing id (id49860660)",
      optional: true,
    },
    marketplace: {
      type: 'string',
      description: 'Currency: com (USD), eu (EUR), co.uk (GBP)',
      optional: true,
    },
    currency: {
      type: 'string',
      description: "ISO 4217 code of the prices: the marketplace's, or a listing's seller's",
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
      items: { type: 'object', properties: WATCHLOG_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
