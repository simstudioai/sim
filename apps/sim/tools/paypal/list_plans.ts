import { PAYPAL_PAGE_TOTALS, PAYPAL_PLAN_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalListPlansParams, PaypalPlanListResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalHeaders,
  paypalPageParams,
  paypalPageQuery,
  paypalPageTotals,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalListPlansTool: ToolConfig<PaypalListPlansParams, PaypalPlanListResponse> = {
  id: 'paypal_list_plans',
  name: 'PayPal List Plans',
  description: 'List subscription billing plans, optionally for one product, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    productId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only plans for this catalog product ID',
    },
    ...paypalPageParams(20, 10, 10000000),
  },
  request: {
    ...PAYPAL_READ,
    headers: (params) => paypalHeaders(params, { representation: true }),
    url: (params) =>
      paypalUrl(params.domain, '/v1/billing/plans', {
        product_id: paypalText(params.productId),
        ...paypalPageQuery(params, 20, 10000000),
      }),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        plans: pickPaypalList(data.plans, PAYPAL_PLAN_PROPERTIES),
        ...paypalPageTotals(data),
      },
    }
  },
  outputs: {
    plans: {
      type: 'array',
      description: 'Plans on this page',
      items: { type: 'object', properties: PAYPAL_PLAN_PROPERTIES },
    },
    ...PAYPAL_PAGE_TOTALS,
  },
}
