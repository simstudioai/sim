import type { PaypalUpdateOrderParams, PaypalUpdateOrderResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalUrl,
} from '@/tools/paypal/utils'
import { readJsonArray } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

export const paypalUpdateOrderTool: ToolConfig<PaypalUpdateOrderParams, PaypalUpdateOrderResponse> =
  {
    id: 'paypal_update_order',
    name: 'PayPal Update Order',
    description:
      'Change a Checkout order that is CREATED or APPROVED with JSON Patch operations, such as a new amount, shipping address or invoice ID.',
    version: '1.0.0',
    effect: 'write',
    oauth: PAYPAL_OAUTH,
    errorExtractor: PAYPAL_ERROR_EXTRACTOR,
    params: {
      ...PAYPAL_AUTH_PARAMS,
      orderId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Order ID',
      },
      operations: {
        type: 'json',
        required: true,
        visibility: 'user-or-llm',
        description:
          'JSON Patch array, such as [{"op": "replace", "path": "/purchase_units/@reference_id==\'default\'/amount", "value": {"currency_code": "USD", "value": "30.00"}}]',
      },
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(params.domain, `/v2/checkout/orders/${paypalId(params.orderId, 'orderId')}`),
      method: 'PATCH',
      headers: (params) => paypalHeaders(params),
      body: (params) => {
        const operations = readJsonArray(params.operations, 'operations must be a JSON array')
        if (!operations?.length) throw new Error('operations must list at least one change')
        return JSON.stringify(operations)
      },
    },
    transformResponse: async (_response, params) => ({
      success: true,
      output: { orderId: String(params?.orderId ?? '').trim(), updated: true },
    }),
    outputs: {
      orderId: { type: 'string', description: 'ID of the order changed' },
      updated: { type: 'boolean', description: 'Whether PayPal accepted the changes' },
    },
  }
