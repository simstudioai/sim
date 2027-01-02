import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_PRODUCT_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCreateProductParams, PaypalProductResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalRequestIdParam,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

const PRODUCT_TYPES = new Set(['PHYSICAL', 'DIGITAL', 'SERVICE'])

export const paypalCreateProductTool: ToolConfig<PaypalCreateProductParams, PaypalProductResponse> =
  {
    id: 'paypal_create_product',
    name: 'PayPal Create Product',
    description: 'Create a catalog product, the good or service a subscription plan bills for.',
    version: '1.0.0',
    effect: 'write',
    oauth: PAYPAL_OAUTH,
    errorExtractor: PAYPAL_ERROR_EXTRACTOR,
    params: {
      ...PAYPAL_AUTH_PARAMS,
      name: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Product name',
      },
      productType: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'PHYSICAL, DIGITAL or SERVICE',
      },
      productId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your product ID, such as a SKU. PayPal generates one if left empty',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Product description',
      },
      category: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'PayPal product category code, such as SOFTWARE or ONLINE_SERVICES',
      },
      imageUrl: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Product image URL',
      },
      homeUrl: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Product home page URL',
      },
      ...paypalRequestIdParam('PayPal keeps keys for 72 hours.'),
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) => paypalUrl(params.domain, '/v1/catalogs/products'),
      method: 'POST',
      headers: (params) =>
        paypalHeaders(params, { representation: true, requestId: params.requestId }),
      body: (params) => {
        const type = paypalText(params.productType)?.toUpperCase()
        if (!type || !PRODUCT_TYPES.has(type)) {
          throw new Error('productType must be PHYSICAL, DIGITAL or SERVICE')
        }
        return filterUndefined({
          id: paypalText(params.productId),
          name: paypalText(params.name),
          type,
          description: paypalText(params.description),
          category: paypalText(params.category)?.toUpperCase(),
          image_url: paypalText(params.imageUrl),
          home_url: paypalText(params.homeUrl),
        })
      },
    },
    transformResponse: async (response) => {
      const data = await readPaypalJson(response)
      return { success: true, output: { product: pickPaypal(data, PAYPAL_PRODUCT_PROPERTIES) } }
    },
    outputs: {
      product: {
        type: 'object',
        description: 'The new product',
        properties: PAYPAL_PRODUCT_PROPERTIES,
      },
    },
  }
