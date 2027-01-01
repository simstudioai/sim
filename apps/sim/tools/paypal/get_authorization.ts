import { PAYPAL_AUTHORIZATION_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalAuthorizationIdParams, PaypalAuthorizationResponse } from '@/tools/paypal/types'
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

export const paypalGetAuthorizationTool: ToolConfig<
  PaypalAuthorizationIdParams,
  PaypalAuthorizationResponse
> = {
  id: 'paypal_get_authorization',
  name: 'PayPal Get Authorization',
  description: 'Read an authorized payment by ID, with its status, amount and expiration time.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    authorizationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Authorization ID, from an authorized order',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v2/payments/authorizations/${paypalId(params.authorizationId, 'authorizationId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: { authorization: pickPaypal(data, PAYPAL_AUTHORIZATION_PROPERTIES) },
    }
  },
  outputs: {
    authorization: {
      type: 'object',
      description: 'The authorized payment',
      properties: PAYPAL_AUTHORIZATION_PROPERTIES,
    },
  },
}
