import { PAYPAL_DISPUTE_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalDisputeIdParams, PaypalDisputeResponse } from '@/tools/paypal/types'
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

export const paypalGetDisputeTool: ToolConfig<PaypalDisputeIdParams, PaypalDisputeResponse> = {
  id: 'paypal_get_dispute',
  name: 'PayPal Get Dispute',
  description:
    'Read a dispute by ID, with the disputed transactions, messages, evidence, offers, outcome and the responses open to you.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    disputeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Dispute ID, such as PP-D-27803',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v1/customer/disputes/${paypalId(params.disputeId, 'disputeId')}`),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { dispute: pickPaypal(data, PAYPAL_DISPUTE_PROPERTIES) } }
  },
  outputs: {
    dispute: { type: 'object', description: 'The dispute', properties: PAYPAL_DISPUTE_PROPERTIES },
  },
}
