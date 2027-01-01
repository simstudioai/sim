import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_ORDER_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalOrderActionParams, PaypalOrderResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalRequestIdParam,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/** Capture and Authorize take the same order ID, optional payment source and idempotency key. */
export function paypalOrderActionTool(definition: {
  id: string
  name: string
  description: string
  action: 'capture' | 'authorize'
}): ToolConfig<PaypalOrderActionParams, PaypalOrderResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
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
        description: 'ID of the order the payer approved',
      },
      paymentSource: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'payment_source object, only when charging a vaulted or tokenized source instead of the payer approval',
      },
      ...paypalRequestIdParam('PayPal keeps keys for 6 hours.'),
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(
          params.domain,
          `/v2/checkout/orders/${paypalId(params.orderId, 'orderId')}/${definition.action}`
        ),
      method: 'POST',
      headers: (params) =>
        paypalHeaders(params, { representation: true, requestId: params.requestId }),
      body: (params) =>
        filterUndefined({
          payment_source: readJsonObject(
            params.paymentSource,
            'paymentSource must be a JSON object'
          ),
        }),
    },
    transformResponse: async (response) => {
      const data = await readPaypalJson(response)
      return { success: true, output: { order: pickPaypal(data, PAYPAL_ORDER_PROPERTIES) } }
    },
    outputs: {
      order: {
        type: 'object',
        description: `The order, with the new ${definition.action === 'capture' ? 'capture' : 'authorization'} in purchase_units[].payments`,
        properties: PAYPAL_ORDER_PROPERTIES,
      },
    },
  }
}
