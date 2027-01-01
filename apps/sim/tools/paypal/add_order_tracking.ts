import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_ORDER_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalAddOrderTrackingParams, PaypalOrderResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalBoolean,
  paypalHeaders,
  paypalId,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonArray } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

export const paypalAddOrderTrackingTool: ToolConfig<
  PaypalAddOrderTrackingParams,
  PaypalOrderResponse
> = {
  id: 'paypal_add_order_tracking',
  name: 'PayPal Add Order Tracking',
  description:
    'Add a shipment tracking number to a captured order, optionally emailing it to the payer.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    orderId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Order ID' },
    captureId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Capture ID of the payment the shipment is for',
    },
    trackingNumber: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Shipment tracking number',
    },
    carrier: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'PayPal carrier code, such as UPS, FEDEX, USPS, DHL or ROYAL_MAIL, or OTHER with carrierNameOther',
    },
    carrierNameOther: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Carrier name, only when carrier is OTHER',
    },
    notifyPayer: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email the tracking details to the payer',
    },
    items: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Items in the shipment: [{"name": "T-shirt", "quantity": "1", "sku": "TS-1"}]',
    },
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(params.domain, `/v2/checkout/orders/${paypalId(params.orderId, 'orderId')}/track`),
    method: 'POST',
    headers: (params) => paypalHeaders(params),
    body: (params) =>
      filterUndefined({
        capture_id: paypalText(params.captureId),
        tracking_number: paypalText(params.trackingNumber),
        carrier: paypalText(params.carrier)?.toUpperCase(),
        carrier_name_other: paypalText(params.carrierNameOther),
        notify_payer: paypalBoolean(params.notifyPayer),
        items: readJsonArray(params.items, 'items must be a JSON array'),
      }),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { order: pickPaypal(data, PAYPAL_ORDER_PROPERTIES) } }
  },
  outputs: {
    order: {
      type: 'object',
      description: 'The order with the tracker added',
      properties: PAYPAL_ORDER_PROPERTIES,
    },
  },
}
