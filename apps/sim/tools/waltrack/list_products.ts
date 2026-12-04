import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { ToolConfig } from '@/tools/types'
import type {
  WaltrackListProductsParams,
  WaltrackListProductsResponse,
  WaltrackTrackedProduct,
} from '@/tools/waltrack/types'
import { WALTRACK_TRACKED_PRODUCT_OUTPUT_PROPERTIES } from '@/tools/waltrack/types'
import { mapWaltrackTrackedProduct } from '@/tools/waltrack/utils'

export const waltrackListProductsTool: ToolConfig<
  WaltrackListProductsParams,
  WaltrackListProductsResponse
> = {
  id: 'waltrack_list_products',
  name: 'Waltrack List Tracked Products',
  description:
    'List the products on the Waltrack watchlist with their latest, lowest and highest price, optionally narrowed to a watchlist filter.',
  version: '1.0.0',
  effect: 'read',

  params: {
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Watchlist filter: all (default), drops (cheaper than when added), target (at or below the target price), out_of_stock, attention (last check failed) or paused',
    },
    itemId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this item id',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number (defaults to 1)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Products per page (defaults to 20)',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Waltrack API key',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.waltrack.dev/api/v1/products')
      if (params.filter?.trim()) url.searchParams.set('filter', params.filter.trim())
      if (params.itemId?.trim()) url.searchParams.set('item_id', params.itemId.trim())
      if (params.page != null) url.searchParams.set('page', String(params.page))
      if (params.limit != null) url.searchParams.set('limit', String(params.limit))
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
        products: toArray(data.products)
          .map(mapWaltrackTrackedProduct)
          .filter((item): item is WaltrackTrackedProduct => item !== null),
        total: toNumberOrNull(data.total),
        page: toNumberOrNull(data.page),
      },
    }
  },

  outputs: {
    products: {
      type: 'array',
      description: 'Tracked products on this page',
      optional: true,
      items: { type: 'object', properties: WALTRACK_TRACKED_PRODUCT_OUTPUT_PROPERTIES },
    },
    total: {
      type: 'number',
      description: 'Products matching the filters',
      optional: true,
    },
    page: {
      type: 'number',
      description: 'Page returned',
      optional: true,
    },
  },
}
