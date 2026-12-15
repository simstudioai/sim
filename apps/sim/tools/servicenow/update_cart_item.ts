import { ErrorExtractorId } from '@/tools/error-extractors'
import { cartSummaryOutputs, readCartSummary } from '@/tools/servicenow/cart'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowUpdateCartItemParams,
  ServiceNowUpdateCartItemResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateCartItemTool: ToolConfig<
  ServiceNowUpdateCartItemParams,
  ServiceNowUpdateCartItemResponse
> = {
  id: 'servicenow_update_cart_item',
  name: 'Update ServiceNow Cart Item',
  description:
    "Change the quantity or variables of one item in the authenticated user's ServiceNow cart. Returns the whole cart after the change.",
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
        'cart_item_id of the item to update, as returned by Get ServiceNow Cart or Add Item to ServiceNow Cart.',
    },
    quantity: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'New quantity of the item.',
    },
    variables: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Name-value pairs for the item variables, as a JSON object (e.g., {"acrobat": "true"}). Required when the item has mandatory variables.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      return `${baseUrl}/api/sn_sc/servicecatalog/cart/${safeUrlPathSegment(params.cartItemSysId, 'cartItemSysId')}`
    },
    method: 'PUT',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const raw: unknown = params.quantity
      const quantity = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
      if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 0) {
        throw new Error('quantity is required and must be a whole number of at least 0')
      }
      const variables = parseJsonObjectParam(params.variables, 'variables')

      const body: Record<string, unknown> = { sysparm_quantity: String(quantity) }
      if (variables) body.variables = variables
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    return { success: true, output: readCartSummary(data.result) }
  },

  outputs: cartSummaryOutputs,
}
