import { toRecord } from '@sim/utils/object'
import type {
  BrickTrackTrackProductParams,
  BrickTrackTrackProductResponse,
} from '@/tools/bricktrack/types'
import { BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/bricktrack/types'
import { mapBrickTrackProduct } from '@/tools/bricktrack/utils'
import type { ToolConfig } from '@/tools/types'

export const bricktrackTrackProductTool: ToolConfig<
  BrickTrackTrackProductParams,
  BrickTrackTrackProductResponse
> = {
  id: 'bricktrack_track_product',
  name: 'BrickTrack Track Product',
  description:
    'Add a LEGO set to the BrickTrack watchlist, checked on a schedule, with an optional target price for email alerts.',
  version: '1.0.0',
  effect: 'write',

  params: {
    product: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Set number (75192) or LEGO product link',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'LEGO store, e.g. com for lego.com/en-us (defaults to "com")',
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
      description: 'BrickTrack API key',
    },
  },

  request: {
    url: 'https://www.bricktrack.dev/api/v1/products',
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
        ...mapBrickTrackProduct(data),
      },
    }
  },

  outputs: {
    ...BRICKTRACK_PRODUCT_OUTPUT_PROPERTIES,
  },
}
