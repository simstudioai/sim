import { PAYPAL_PRODUCT_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalProductIdParams, PaypalProductResponse } from '@/tools/paypal/types'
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

export const paypalGetProductTool: ToolConfig<PaypalProductIdParams, PaypalProductResponse> = {
  id: 'paypal_get_product',
  name: 'PayPal Get Product',
  description: 'Read a catalog product by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Product ID, such as PROD-XXCD1234QWER65782',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v1/catalogs/products/${paypalId(params.productId, 'productId')}`),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { product: pickPaypal(data, PAYPAL_PRODUCT_PROPERTIES) } }
  },
  outputs: {
    product: { type: 'object', description: 'The product', properties: PAYPAL_PRODUCT_PROPERTIES },
  },
}
