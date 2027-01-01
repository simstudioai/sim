import {
  PAYPAL_PAGE_TOTALS,
  PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES,
  PAYPAL_PAYOUT_ITEM_PROPERTIES,
} from '@/tools/paypal/outputs'
import type { PaypalGetPayoutBatchParams, PaypalPayoutBatchResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalId,
  paypalPageParams,
  paypalPageQuery,
  paypalPageTotals,
  paypalText,
  paypalUrl,
  pickPaypal,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalGetPayoutBatchTool: ToolConfig<
  PaypalGetPayoutBatchParams,
  PaypalPayoutBatchResponse
> = {
  id: 'paypal_get_payout_batch',
  name: 'PayPal Get Payout Batch',
  description:
    'Read a payout batch: its status and totals, and one page of its payout items with each transaction status.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    payoutBatchId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Payout batch ID, from Create Payout',
    },
    ...paypalPageParams(1000, undefined, 1000),
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only these fields, such as batch_header to skip the items',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v1/payments/payouts/${paypalId(params.payoutBatchId, 'payoutBatchId')}`,
        { ...paypalPageQuery(params, 1000, 1000), fields: paypalText(params.fields) }
      ),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        batchHeader: pickPaypal(data.batch_header, PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES),
        items: pickPaypalList(data.items, PAYPAL_PAYOUT_ITEM_PROPERTIES),
        ...paypalPageTotals(data),
      },
    }
  },
  outputs: {
    batchHeader: {
      type: 'object',
      description: 'Batch status, amount and fees',
      properties: PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES,
    },
    items: {
      type: 'array',
      description: 'Payout items on this page',
      items: { type: 'object', properties: PAYPAL_PAYOUT_ITEM_PROPERTIES },
    },
    ...PAYPAL_PAGE_TOTALS,
  },
}
