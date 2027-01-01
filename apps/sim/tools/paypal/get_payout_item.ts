import { PAYPAL_PAYOUT_ITEM_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalPayoutItemIdParams, PaypalPayoutItemResponse } from '@/tools/paypal/types'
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

export const paypalGetPayoutItemTool: ToolConfig<
  PaypalPayoutItemIdParams,
  PaypalPayoutItemResponse
> = {
  id: 'paypal_get_payout_item',
  name: 'PayPal Get Payout Item',
  description: 'Read one payout item by ID, with its transaction status, amount and fee.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    payoutItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Payout item ID, from Get Payout Batch',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v1/payments/payouts-item/${paypalId(params.payoutItemId, 'payoutItemId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: { payoutItem: pickPaypal(data, PAYPAL_PAYOUT_ITEM_PROPERTIES) },
    }
  },
  outputs: {
    payoutItem: {
      type: 'object',
      description: 'The payout item',
      properties: PAYPAL_PAYOUT_ITEM_PROPERTIES,
    },
  },
}
