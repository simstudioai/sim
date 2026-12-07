import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  PriceBellUntrackProductParams,
  PriceBellUntrackProductResponse,
} from '@/tools/pricebell/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const pricebellUntrackProductTool: ToolConfig<
  PriceBellUntrackProductParams,
  PriceBellUntrackProductResponse
> = {
  id: 'pricebell_untrack_product',
  name: 'PriceBell Stop Tracking',
  description: 'Remove a product from the PriceBell watchlist.',
  version: '1.0.0',
  effect: 'write',

  params: {
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the tracked product, returned when it was added',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'PriceBell API key',
    },
  },

  request: {
    url: (params) =>
      `https://www.pricebell.dev/api/v1/products/${safeUrlPathSegment(params.productId, 'productId')}`,
    method: 'DELETE',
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
        deleted: toBooleanOrNull(data.deleted),
        productId: toStringOrNull(data.product_id),
      },
    }
  },

  outputs: {
    deleted: {
      type: 'boolean',
      description: 'Whether the product was removed',
      optional: true,
    },
    productId: {
      type: 'string',
      description: 'Id of the removed product',
      optional: true,
    },
  },
}
