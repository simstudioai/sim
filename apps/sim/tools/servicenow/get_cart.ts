import { authParams } from '@/tools/servicenow/params'
import type { ServiceNowGetCartParams, ServiceNowGetCartResponse } from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  isRecord,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecordArray,
  readString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getCartTool: ToolConfig<ServiceNowGetCartParams, ServiceNowGetCartResponse> = {
  id: 'servicenow_get_cart',
  name: 'Get ServiceNow Cart',
  description:
    "Read the authenticated user's ServiceNow service catalog cart: its sys_id, subtotals, and every item in it with price, quantity, and variables.",
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
  },

  request: {
    url: (params) => `${normalizeInstanceUrl(params.instanceUrl)}/api/sn_sc/servicecatalog/cart`,
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const cart = isRecord(data.result) ? data.result : null

    /**
     * ServiceNow groups cart items under one key per recurring frequency
     * (`none`, `daily`, `monthly`, `yearly`), each holding an `items` array.
     */
    const items = cart
      ? Object.values(cart)
          .filter(isRecord)
          .flatMap((group) => readRecordArray(group, 'items'))
      : []

    return {
      success: true,
      output: {
        cartId: cart ? readString(cart, 'cart_id') : null,
        subtotalPrice: cart ? readString(cart, 'subtotal_price') : null,
        subtotalRecurringPrice: cart ? readString(cart, 'subtotal_recurring_price') : null,
        items,
        cart,
        metadata: { itemCount: items.length },
      },
    }
  },

  outputs: {
    cartId: {
      type: 'string',
      description: 'Sys_id of the cart, used by Empty ServiceNow Cart',
      nullable: true,
    },
    subtotalPrice: {
      type: 'string',
      description: 'Subtotal of all items in the cart, formatted with its currency',
      nullable: true,
    },
    subtotalRecurringPrice: {
      type: 'string',
      description: 'Subtotal of the recurring fees of all items in the cart',
      nullable: true,
    },
    items: {
      type: 'array',
      description: 'Every item in the cart, flattened from the per-recurring-frequency groups',
      items: {
        type: 'object',
        properties: {
          cart_item_id: { type: 'string', description: 'Sys_id of the item in this cart' },
          catalog_item_id: { type: 'string', description: 'Sys_id of the catalog item' },
          item_id: { type: 'string', description: 'Catalog sys_id of the item' },
          item_name: { type: 'string', description: 'Item name' },
          short_description: { type: 'string', description: 'Short description of the item' },
          quantity: { type: 'string', description: 'Quantity in the cart' },
          price: { type: 'string', description: 'Item price' },
          localized_price: { type: 'string', description: 'Price in local currency' },
          subtotal_price: { type: 'string', description: 'Item subtotal (price x quantity)' },
          recurring_frequency: {
            type: 'string',
            description: 'How often the recurring fee is charged',
            nullable: true,
          },
          recurring_price: { type: 'string', description: 'Recurring fee for the item' },
          delivery_time: { type: 'string', description: 'Time the item takes to be delivered' },
          sys_class_name: { type: 'string', description: 'Catalog item table' },
          variables: { type: 'json', description: 'Variable values set on the cart item' },
        },
      },
    },
    cart: {
      type: 'json',
      description:
        'The full cart as ServiceNow returns it, including the per-recurring-frequency groups (none, daily, monthly, yearly) and their subtotal and title fields',
      nullable: true,
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        itemCount: { type: 'number', description: 'Number of items in the cart' },
      },
    },
  },
}
