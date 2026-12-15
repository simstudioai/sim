import type { ServiceNowCartSummary } from '@/tools/servicenow/types'
import { isRecord, readRecordArray, readString, toRecordObject } from '@/tools/servicenow/utils'
import type { ToolOutputProperty } from '@/tools/types'

/**
 * Reads a cart as the Service Catalog API returns it from `GET /cart`, `PUT /cart/{cart_item_id}`
 * and a two-step `POST /cart/checkout`. Items are grouped under one key per recurring frequency
 * (`none`, `daily`, `monthly`, `yearly`), each holding an `items` array; they come back flattened.
 */
export function readCartSummary(result: unknown): ServiceNowCartSummary {
  const cart = toRecordObject(result)
  const items = Object.values(cart)
    .filter(isRecord)
    .flatMap((group) => readRecordArray(group, 'items'))

  return {
    cartId: readString(cart, 'cart_id'),
    subtotalPrice: readString(cart, 'subtotal_price'),
    subtotalRecurringPrice: readString(cart, 'subtotal_recurring_price'),
    items,
    cart: isRecord(result) ? result : null,
  }
}

/** Outputs of {@link readCartSummary}. */
export const cartSummaryOutputs: Record<keyof ServiceNowCartSummary, ToolOutputProperty> = {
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
}
