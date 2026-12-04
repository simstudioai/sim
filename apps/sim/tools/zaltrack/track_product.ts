import { toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  ZalTrackTrackProductParams,
  ZalTrackTrackProductResponse,
} from '@/tools/zaltrack/types'
import { ZALTRACK_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/zaltrack/types'
import { mapZalTrackProduct } from '@/tools/zaltrack/utils'

export const zaltrackTrackProductTool: ToolConfig<
  ZalTrackTrackProductParams,
  ZalTrackTrackProductResponse
> = {
  id: 'zaltrack_track_product',
  name: 'ZalTrack Track Product',
  description:
    'Add a Zalando article to the ZalTrack watchlist, checked on a schedule, with an optional target price for email alerts.',
  version: '1.0.0',
  effect: 'write',

  params: {
    product: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Article reference (NI112N022-A11) or Zalando product link. A reference alone works only for an article ZalTrack already knows (a search result, or one added by its link before): otherwise send its link',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zalando store, e.g. de for zalando.de (defaults to "de")',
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
      description: 'ZalTrack API key',
    },
  },

  request: {
    url: 'https://www.zaltrack.dev/api/v1/products',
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
        ...mapZalTrackProduct(data),
      },
    }
  },

  outputs: {
    ...ZALTRACK_PRODUCT_OUTPUT_PROPERTIES,
  },
}
