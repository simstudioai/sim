import { toRecord } from '@sim/utils/object'
import type {
  PriceBellTrackProductParams,
  PriceBellTrackProductResponse,
} from '@/tools/pricebell/types'
import { PRICEBELL_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/pricebell/types'
import { mapPriceBellProduct } from '@/tools/pricebell/utils'
import type { ToolConfig } from '@/tools/types'

export const pricebellTrackProductTool: ToolConfig<
  PriceBellTrackProductParams,
  PriceBellTrackProductResponse
> = {
  id: 'pricebell_track_product',
  name: 'PriceBell Track Product',
  description:
    'Add a Google Shopping product to the PriceBell watchlist in one country, checked on a schedule, with an optional target price for email alerts.',
  version: '1.0.0',
  effect: 'write',

  params: {
    product: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Google Shopping product ID (6883422599141817139) or Google Shopping product link',
    },
    marketplace: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Google Shopping country, as a two-letter code: us (default), gb, fr, de, ca, au and 27 more; prices are in its currency',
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
      description: 'PriceBell API key',
    },
  },

  request: {
    url: 'https://www.pricebell.dev/api/v1/products',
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
        ...mapPriceBellProduct(data),
      },
    }
  },

  outputs: {
    ...PRICEBELL_PRODUCT_OUTPUT_PROPERTIES,
  },
}
