import { toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import type {
  ZalTrackCheckProductParams,
  ZalTrackCheckProductResponse,
} from '@/tools/zaltrack/types'
import { ZALTRACK_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/zaltrack/types'
import { mapZalTrackProduct } from '@/tools/zaltrack/utils'

export const zaltrackCheckProductTool: ToolConfig<
  ZalTrackCheckProductParams,
  ZalTrackCheckProductResponse
> = {
  id: 'zaltrack_check_product',
  name: 'ZalTrack Check Price Now',
  description: "Check a tracked product's price right away (1 credit, at most once per 5 minutes).",
  version: '1.0.0',
  effect: 'write',

  params: {
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the tracked product, returned when it was added',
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
    url: (params) => {
      const url = new URL(
        `https://www.zaltrack.dev/api/v1/products/${safeUrlPathSegment(params.productId, 'productId')}/check`
      )
      if (params.wait != null) url.searchParams.set('wait', String(params.wait))
      return url.toString()
    },
    method: 'POST',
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
        ...mapZalTrackProduct(data),
      },
    }
  },

  outputs: {
    ...ZALTRACK_PRODUCT_OUTPUT_PROPERTIES,
  },
}
