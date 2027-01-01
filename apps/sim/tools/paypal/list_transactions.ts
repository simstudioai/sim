import { toStringOrNull } from '@sim/utils/coerce'
import { PAYPAL_TRANSACTION_DETAIL_PROPERTIES } from '@/tools/paypal/outputs'
import type {
  PaypalListTransactionsParams,
  PaypalListTransactionsResponse,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalBoundedNumber,
  paypalPageTotals,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalListTransactionsTool: ToolConfig<
  PaypalListTransactionsParams,
  PaypalListTransactionsResponse
> = {
  id: 'paypal_list_transactions',
  name: 'PayPal List Transactions',
  description:
    'List account transactions between two dates up to 31 days apart, within the last three years, one page at a time. New transactions take up to three hours to appear.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Start of the range with seconds, such as 2025-01-01T00:00:00Z',
    },
    endDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'End of the range with seconds, at most 31 days after startDate',
    },
    transactionId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this transaction ID (17 characters, or 19 for an order ID)',
    },
    transactionType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this transaction event code, such as T0006',
    },
    transactionStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this status: D denied, P pending, S success, V reversed',
    },
    transactionAmount: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only gross amounts in this range, in the smallest currency unit, such as [500 TO 1005] for 5.00 to 10.05',
    },
    transactionCurrency: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this currency, such as USD',
    },
    paymentInstrumentType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only CREDITCARD or DEBITCARD transactions',
    },
    storeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this store ID',
    },
    terminalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this terminal ID',
    },
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Details to return, comma-separated: transaction_info (default), payer_info, shipping_info, auction_info, cart_info, incentive_info, store_info, or all',
    },
    balanceAffectingRecordsOnly: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Y (default) for balance-affecting transactions only, or N for all',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, from 1 (default 1)',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Transactions per page, from 1 to 500 (default 100)',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) => {
      const balanceOnly = paypalText(params.balanceAffectingRecordsOnly)?.toUpperCase()
      if (balanceOnly && balanceOnly !== 'Y' && balanceOnly !== 'N') {
        throw new Error('balanceAffectingRecordsOnly must be Y or N')
      }
      return paypalUrl(params.domain, '/v1/reporting/transactions', {
        start_date: paypalText(params.startDate),
        end_date: paypalText(params.endDate),
        transaction_id: paypalText(params.transactionId),
        transaction_type: paypalText(params.transactionType),
        transaction_status: paypalText(params.transactionStatus)?.toUpperCase(),
        transaction_amount: paypalText(params.transactionAmount),
        transaction_currency: paypalText(params.transactionCurrency)?.toUpperCase(),
        payment_instrument_type: paypalText(params.paymentInstrumentType)?.toUpperCase(),
        store_id: paypalText(params.storeId),
        terminal_id: paypalText(params.terminalId),
        fields: paypalText(params.fields)?.replace(/\s+/g, ''),
        balance_affecting_records_only: balanceOnly,
        page: paypalBoundedNumber(params.page, 'page', 1, 2_147_483_647),
        page_size: paypalBoundedNumber(params.pageSize, 'pageSize', 1, 500),
      })
    },
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        transactions: pickPaypalList(
          data.transaction_details,
          PAYPAL_TRANSACTION_DETAIL_PROPERTIES
        ),
        accountNumber: toStringOrNull(data.account_number),
        startDate: toStringOrNull(data.start_date),
        endDate: toStringOrNull(data.end_date),
        lastRefreshedDatetime: toStringOrNull(data.last_refreshed_datetime),
        page: typeof data.page === 'number' ? data.page : null,
        ...paypalPageTotals(data),
      },
    }
  },
  outputs: {
    transactions: {
      type: 'array',
      description: 'Transactions on this page',
      items: { type: 'object', properties: PAYPAL_TRANSACTION_DETAIL_PROPERTIES },
    },
    accountNumber: { type: 'string', description: 'Your merchant account number', nullable: true },
    startDate: { type: 'string', description: 'Start of the range searched', nullable: true },
    endDate: { type: 'string', description: 'End of the range searched', nullable: true },
    lastRefreshedDatetime: {
      type: 'string',
      description: 'When the transaction data was last refreshed',
      nullable: true,
    },
    page: { type: 'number', description: 'Page returned', nullable: true },
    totalItems: {
      type: 'number',
      description: 'Total matching transactions',
      nullable: true,
    },
    totalPages: { type: 'number', description: 'Total pages', nullable: true },
  },
}
