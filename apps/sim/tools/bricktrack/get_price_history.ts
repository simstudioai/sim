import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BrickTrackGetPriceHistoryParams,
  BrickTrackGetPriceHistoryResponse,
  BrickTrackPricePoint,
} from '@/tools/bricktrack/types'
import { BRICKTRACK_PRICE_POINT_OUTPUT_PROPERTIES } from '@/tools/bricktrack/types'
import { mapBrickTrackPricePoint } from '@/tools/bricktrack/utils'
import type { ToolConfig } from '@/tools/types'

export const bricktrackGetPriceHistoryTool: ToolConfig<
  BrickTrackGetPriceHistoryParams,
  BrickTrackGetPriceHistoryResponse
> = {
  id: 'bricktrack_get_price_history',
  name: 'BrickTrack Get Price History',
  description:
    'Get every price read for a LEGO set over a period, oldest first, with its lowest, highest and average price. The product does not have to be tracked.',
  version: '1.0.0',
  effect: 'read',

  params: {
    setNumber: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'LEGO set number (4 to 7 digits, like 75192)',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'LEGO store, e.g. com for lego.com/en-us (defaults to "com")',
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
      const url = new URL('https://www.bricktrack.dev/api/v1/history')
      url.searchParams.set('set_number', params.setNumber.trim())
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
        setNumber: toStringOrNull(data.set_number),
        marketplace: toStringOrNull(data.marketplace),
        currency: toStringOrNull(data.currency),
        lowestPrice: toNumberOrNull(data.lowest_price),
        highestPrice: toNumberOrNull(data.highest_price),
        averagePrice: toNumberOrNull(data.average_price),
        historyDays: toNumberOrNull(data.history_days),
        historyLimited: toBooleanOrNull(data.history_limited),
        history: toArray(data.history)
          .map(mapBrickTrackPricePoint)
          .filter((item): item is BrickTrackPricePoint => item !== null),
      },
    }
  },

  outputs: {
    setNumber: {
      type: 'string',
      description: 'LEGO set number (4 to 7 digits, like 75192)',
      optional: true,
    },
    marketplace: {
      type: 'string',
      description: 'LEGO store',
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
      items: { type: 'object', properties: BRICKTRACK_PRICE_POINT_OUTPUT_PROPERTIES },
    },
  },
}
