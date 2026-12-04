import { toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WatchlogTrackProductParams,
  WatchlogTrackProductResponse,
} from '@/tools/watchlog/types'
import { WATCHLOG_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/watchlog/types'
import { mapWatchlogProduct } from '@/tools/watchlog/utils'

export const watchlogTrackProductTool: ToolConfig<
  WatchlogTrackProductParams,
  WatchlogTrackProductResponse
> = {
  id: 'watchlog_track_product',
  name: 'Watchlog Track Product',
  description:
    'Add a watch to the Watchlog watchlist, checked on a schedule, with an optional target price for email alerts.',
  version: '1.0.0',
  effect: 'write',

  params: {
    product: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Reference number (126610LN), with its filters if any (126610LN:used:europe), listing id (id49860660) or listing link',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Currency of the prices: com (USD), eu (EUR), co.uk (GBP) (defaults to "com")',
    },
    targetPrice: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email the owner when the price goes at or below this amount',
    },
    intervalMinutes: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Minutes between two checks: 5, 30, 60, 360, 720, 1440 (1440 = daily, the default). Checks faster than daily need a paid plan or a credit pack',
    },
    wait: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Answer once the check is done, up to 45 seconds (defaults to false)',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Watchlog API key',
    },
  },

  request: {
    url: 'https://www.watchlog.dev/api/v1/products',
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      product: params.product.trim(),
      ...(params.marketplace?.trim() && { marketplace: params.marketplace.trim() }),
      ...(params.targetPrice != null && { target_price: params.targetPrice }),
      ...(params.intervalMinutes != null && { interval_minutes: params.intervalMinutes }),
      ...(params.wait != null && { wait: params.wait }),
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        ...mapWatchlogProduct(data),
      },
    }
  },

  outputs: {
    ...WATCHLOG_PRODUCT_OUTPUT_PROPERTIES,
  },
}
