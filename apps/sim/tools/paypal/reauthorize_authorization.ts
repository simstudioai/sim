import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_AUTHORIZATION_PROPERTIES } from '@/tools/paypal/outputs'
import type {
  PaypalAuthorizationResponse,
  PaypalReauthorizeAuthorizationParams,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalMoney,
  paypalRequestIdParam,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalReauthorizeAuthorizationTool: ToolConfig<
  PaypalReauthorizeAuthorizationParams,
  PaypalAuthorizationResponse
> = {
  id: 'paypal_reauthorize_authorization',
  name: 'PayPal Reauthorize Authorization',
  description:
    'Reauthorize a PayPal account payment after its three-day honor period, within 29 days of the original authorization. Returns the new authorization.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    authorizationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the original authorization',
    },
    amount: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Amount to reauthorize as a decimal string. Leave empty for the original amount',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Three-letter currency code of the amount, such as USD',
    },
    ...paypalRequestIdParam(),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v2/payments/authorizations/${paypalId(params.authorizationId, 'authorizationId')}/reauthorize`
      ),
    method: 'POST',
    headers: (params) =>
      paypalHeaders(params, { representation: true, requestId: params.requestId }),
    body: (params) =>
      filterUndefined({ amount: paypalMoney(params.amount, params.currencyCode, 'amount') }),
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
      description: 'The new authorization',
      properties: PAYPAL_AUTHORIZATION_PROPERTIES,
    },
  },
}
