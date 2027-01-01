import {
  PAYPAL_PAGE_TOTALS,
  PAYPAL_SUBSCRIPTION_TRANSACTION_PROPERTIES,
} from '@/tools/paypal/outputs'
import type {
  PaypalListSubscriptionTransactionsParams,
  PaypalSubscriptionTransactionsResponse,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalId,
  paypalPageTotals,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalListSubscriptionTransactionsTool: ToolConfig<
  PaypalListSubscriptionTransactionsParams,
  PaypalSubscriptionTransactionsResponse
> = {
  id: 'paypal_list_subscription_transactions',
  name: 'PayPal List Subscription Transactions',
  description: 'List the payments made on a subscription between two times.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    subscriptionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Subscription ID',
    },
    startTime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Start of the range with seconds, such as 2025-01-01T00:00:00Z',
    },
    endTime: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'End of the range with seconds, such as 2025-01-31T23:59:59Z',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v1/billing/subscriptions/${paypalId(params.subscriptionId, 'subscriptionId')}/transactions`,
        { start_time: paypalText(params.startTime), end_time: paypalText(params.endTime) }
      ),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        transactions: pickPaypalList(data.transactions, PAYPAL_SUBSCRIPTION_TRANSACTION_PROPERTIES),
        ...paypalPageTotals(data),
      },
    }
  },
  outputs: {
    transactions: {
      type: 'array',
      description: 'Payments in the range',
      items: { type: 'object', properties: PAYPAL_SUBSCRIPTION_TRANSACTION_PROPERTIES },
    },
    ...PAYPAL_PAGE_TOTALS,
  },
}
