import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowRemoveCartItemParams,
  ServiceNowRemoveCartItemResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, normalizeInstanceUrl } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const removeCartItemTool: ToolConfig<
  ServiceNowRemoveCartItemParams,
  ServiceNowRemoveCartItemResponse
> = {
  id: 'servicenow_remove_cart_item',
  name: 'Remove ServiceNow Cart Item',
  description: "Remove one item from the authenticated user's ServiceNow cart.",
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    cartItemSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'cart_item_id of the item to remove, as returned by Get ServiceNow Cart or Add Item to ServiceNow Cart.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      return `${baseUrl}/api/sn_sc/servicecatalog/cart/${safeUrlPathSegment(params.cartItemSysId, 'cartItemSysId')}`
    },
    method: 'DELETE',
    headers: (params) => buildServiceNowHeaders(params),
  },

  /** Success is `204 No Content`. */
  transformResponse: async (_response: Response, params?: ServiceNowRemoveCartItemParams) => {
    return {
      success: true,
      output: { removed: true, cartItemSysId: params?.cartItemSysId?.trim() ?? '' },
    }
  },

  outputs: {
    removed: { type: 'boolean', description: 'Whether the item was removed from the cart' },
    cartItemSysId: { type: 'string', description: 'cart_item_id of the item that was removed' },
  },
}
