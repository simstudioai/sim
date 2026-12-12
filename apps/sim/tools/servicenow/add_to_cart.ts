import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowAddToCartParams,
  ServiceNowAddToCartResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readRecordArray,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const addToCartTool: ToolConfig<ServiceNowAddToCartParams, ServiceNowAddToCartResponse> = {
  id: 'servicenow_add_to_cart',
  name: 'Add Item to ServiceNow Cart',
  description:
    "Add a catalog item to the authenticated user's ServiceNow cart. Submit the cart with Submit ServiceNow Cart to turn its items into one request.",
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    catalogItemSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the catalog item to add. Use List ServiceNow Catalog Items to find it.',
    },
    quantity: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Quantity to add. Must not be negative. Defaults to 1.',
    },
    requestedFor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'sys_id of the sys_user the item is ordered for.',
    },
    variables: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Name-value pairs for the catalog item variables, as a JSON object (e.g., {"acrobat": "true"}). All variables the item marks mandatory must be supplied.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const itemSysId = params.catalogItemSysId?.trim()
      if (!itemSysId) {
        throw new Error('A catalog item sys_id is required')
      }
      return `${baseUrl}/api/sn_sc/servicecatalog/items/${safeUrlPathSegment(itemSysId, 'catalogItemSysId')}/add_to_cart`
    },
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const variables = parseJsonObjectParam(params.variables, 'variables')

      const body: Record<string, unknown> = {
        sysparm_quantity: params.quantity ?? 1,
      }
      const requestedFor = params.requestedFor?.trim()
      if (requestedFor) body.sysparm_requested_for = requestedFor
      if (variables) body.variables = variables
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)

    return {
      success: true,
      output: {
        cartId: readString(result, 'cart_id'),
        subtotal: readString(result, 'subtotal'),
        items: readRecordArray(result, 'items'),
      },
    }
  },

  outputs: {
    cartId: { type: 'string', description: 'Sys_id of the cart', nullable: true },
    subtotal: {
      type: 'string',
      description: 'Subtotal of the items in the cart, formatted with its currency',
      nullable: true,
    },
    items: {
      type: 'array',
      description: 'Every item now in the cart',
      items: {
        type: 'object',
        properties: {
          cart_item_id: {
            type: 'string',
            description: 'Sys_id of the cart item, used to edit or remove it',
          },
          catalog_item_id: { type: 'string', description: 'Sys_id of the catalog item' },
          item_name: { type: 'string', description: 'Item name' },
          quantity: { type: 'string', description: 'Quantity in the cart' },
          price: { type: 'string', description: 'Base price' },
          localized_price: {
            type: 'string',
            description: "Price in the user's local currency",
          },
          recurring_price: { type: 'string', description: 'Recurring price' },
          localized_recurring_price: {
            type: 'string',
            description: "Recurring price in the user's local currency",
          },
          recurring_frequency: {
            type: 'string',
            description: 'How often the recurring price is charged',
            nullable: true,
          },
        },
      },
    },
  },
}
