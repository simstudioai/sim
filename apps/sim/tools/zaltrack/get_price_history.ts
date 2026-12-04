import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  ZalTrackGetPriceHistoryParams,
  ZalTrackGetPriceHistoryResponse,
  ZalTrackPricePoint,
} from '@/tools/zaltrack/types'
import { ZALTRACK_PRICE_POINT_OUTPUT_PROPERTIES } from '@/tools/zaltrack/types'
import { mapZalTrackPricePoint } from '@/tools/zaltrack/utils'

export const zaltrackGetPriceHistoryTool: ToolConfig<
  ZalTrackGetPriceHistoryParams,
  ZalTrackGetPriceHistoryResponse
> = {
  id: 'zaltrack_get_price_history',
  name: 'ZalTrack Get Price History',
  description:
    'Get every price read for a Zalando article over a period, oldest first, with its lowest, highest and average price. The product does not have to be tracked.',
  version: '1.0.0',
  effect: 'read',

  params: {
    articleId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Zalando article reference (NI112N022-A11)',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zalando store, e.g. de for zalando.de (defaults to "de")',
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
      description: 'ZalTrack API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.zaltrack.dev/api/v1/history')
      url.searchParams.set('article_id', params.articleId.trim())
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
        articleId: toStringOrNull(data.article_id),
        marketplace: toStringOrNull(data.marketplace),
        currency: toStringOrNull(data.currency),
        lowestPrice: toNumberOrNull(data.lowest_price),
        highestPrice: toNumberOrNull(data.highest_price),
        averagePrice: toNumberOrNull(data.average_price),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapZalTrackPricePoint)
          .filter((item): item is ZalTrackPricePoint => item !== null),
      },
    }
  },

  outputs: {
    articleId: {
      type: 'string',
      description: 'Zalando article reference (NI112N022-A11)',
      optional: true,
    },
    marketplace: {
      type: 'string',
      description: 'Zalando store',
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
      items: { type: 'object', properties: ZALTRACK_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
