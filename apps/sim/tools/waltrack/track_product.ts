import { toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WaltrackTrackProductParams,
  WaltrackTrackProductResponse,
} from '@/tools/waltrack/types'
import { WALTRACK_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/waltrack/types'
import { mapWaltrackProduct } from '@/tools/waltrack/utils'

export const waltrackTrackProductTool: ToolConfig<
  WaltrackTrackProductParams,
  WaltrackTrackProductResponse
> = {
  id: 'waltrack_track_product',
  name: 'Waltrack Track Product',
  description:
    'Add a Walmart product to the Waltrack watchlist, checked on a schedule, with an optional target price for email alerts.',
  version: '1.0.0',
  effect: 'write',

  params: {
    product: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Item ID (17835006350) or Walmart product link',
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
      description: 'Waltrack API key',
    },
  },

  request: {
    url: 'https://www.waltrack.dev/api/v1/products',
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      product: params.product.trim(),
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
        ...mapWaltrackProduct(data),
      },
    }
  },

  outputs: {
    ...WALTRACK_PRODUCT_OUTPUT_PROPERTIES,
  },
}
