import { PAYPAL_PAGE_TOTALS, PAYPAL_PRODUCT_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalListProductsParams, PaypalProductListResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalPageParams,
  paypalPageQuery,
  paypalPageTotals,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalListProductsTool: ToolConfig<
  PaypalListProductsParams,
  PaypalProductListResponse
> = {
  id: 'paypal_list_products',
  name: 'PayPal List Products',
  description:
    'List catalog products used by subscription plans, one page at a time. Each has its ID, name, description and creation time; use Get Product for the rest.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: { ...PAYPAL_AUTH_PARAMS, ...paypalPageParams(20, 10, 100000) },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, '/v1/catalogs/products', paypalPageQuery(params, 20, 100000)),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        products: pickPaypalList(data.products, PAYPAL_PRODUCT_PROPERTIES),
        ...paypalPageTotals(data),
      },
    }
  },
  outputs: {
    products: {
      type: 'array',
      description: 'Products on this page',
      items: { type: 'object', properties: PAYPAL_PRODUCT_PROPERTIES },
    },
    ...PAYPAL_PAGE_TOTALS,
  },
}
