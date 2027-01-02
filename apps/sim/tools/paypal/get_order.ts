import { PAYPAL_ORDER_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalGetOrderParams, PaypalOrderResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalId,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalGetOrderTool: ToolConfig<PaypalGetOrderParams, PaypalOrderResponse> = {
  id: 'paypal_get_order',
  name: 'PayPal Get Order',
  description:
    'Read a Checkout order by ID, with its status, purchase units and their authorizations, captures and refunds.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    orderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Order ID, such as 5O190127TN364715T',
    },
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only these fields, comma-separated. The one accepted value is payment_source',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v2/checkout/orders/${paypalId(params.orderId, 'orderId')}`, {
        fields: paypalText(params.fields),
      }),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { order: pickPaypal(data, PAYPAL_ORDER_PROPERTIES) } }
  },
  outputs: {
    order: { type: 'object', description: 'The order', properties: PAYPAL_ORDER_PROPERTIES },
  },
}
