import { PAYPAL_REFUND_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalRefundIdParams, PaypalRefundResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalId,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalGetRefundTool: ToolConfig<PaypalRefundIdParams, PaypalRefundResponse> = {
  id: 'paypal_get_refund',
  name: 'PayPal Get Refund',
  description: 'Read a refund by ID, with its status and amount.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    refundId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Refund ID',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v2/payments/refunds/${paypalId(params.refundId, 'refundId')}`),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { refund: pickPaypal(data, PAYPAL_REFUND_PROPERTIES) } }
  },
  outputs: {
    refund: { type: 'object', description: 'The refund', properties: PAYPAL_REFUND_PROPERTIES },
  },
}
