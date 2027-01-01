import { toStringOrNull } from '@sim/utils/coerce'
import { PAYPAL_BALANCE_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalListBalancesParams, PaypalListBalancesResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalListBalancesTool: ToolConfig<
  PaypalListBalancesParams,
  PaypalListBalancesResponse
> = {
  id: 'paypal_list_balances',
  name: 'PayPal List Balances',
  description:
    'List your PayPal balance in each currency: total, available and withheld, now or at a past time.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    asOfTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Balances at this time, with seconds, such as 2025-01-31T23:59:59Z. Defaults to the latest',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only this currency, such as USD',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, '/v1/reporting/balances', {
        as_of_time: paypalText(params.asOfTime),
        currency_code: paypalText(params.currencyCode)?.toUpperCase(),
      }),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        balances: pickPaypalList(data.balances, PAYPAL_BALANCE_PROPERTIES),
        accountId: toStringOrNull(data.account_id),
        asOfTime: toStringOrNull(data.as_of_time),
        lastRefreshTime: toStringOrNull(data.last_refresh_time),
      },
    }
  },
  outputs: {
    balances: {
      type: 'array',
      description: 'Balance per currency',
      items: { type: 'object', properties: PAYPAL_BALANCE_PROPERTIES },
    },
    accountId: { type: 'string', description: 'Your PayPal payer ID', nullable: true },
    asOfTime: { type: 'string', description: 'Time the balances are for', nullable: true },
    lastRefreshTime: {
      type: 'string',
      description: 'When the balances were last refreshed',
      nullable: true,
    },
  },
}
