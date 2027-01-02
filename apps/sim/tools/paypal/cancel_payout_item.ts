import { PAYPAL_PAYOUT_ITEM_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalPayoutItemIdParams, PaypalPayoutItemResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalCancelPayoutItemTool: ToolConfig<
  PaypalPayoutItemIdParams,
  PaypalPayoutItemResponse
> = {
  id: 'paypal_cancel_payout_item',
  name: 'PayPal Cancel Payout Item',
  description:
    'Cancel an UNCLAIMED payout item, returning the money to your balance. Only an unclaimed item can be cancelled.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    payoutItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the unclaimed payout item',
    },
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v1/payments/payouts-item/${paypalId(params.payoutItemId, 'payoutItemId')}/cancel`
      ),
    method: 'POST',
    headers: (params) => paypalHeaders(params),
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
      description: 'The payout item, now RETURNED',
      properties: PAYPAL_PAYOUT_ITEM_PROPERTIES,
    },
  },
}
