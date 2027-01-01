import { PAYPAL_AUTHORIZATION_PROPERTIES } from '@/tools/paypal/outputs'
import type {
  PaypalVoidAuthorizationParams,
  PaypalVoidAuthorizationResponse,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalRequestIdParam,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalVoidAuthorizationTool: ToolConfig<
  PaypalVoidAuthorizationParams,
  PaypalVoidAuthorizationResponse
> = {
  id: 'paypal_void_authorization',
  name: 'PayPal Void Authorization',
  description:
    'Cancel an authorized payment so its funds are released. A fully captured authorization cannot be voided.',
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
      description: 'Authorization ID',
    },
    ...paypalRequestIdParam(),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v2/payments/authorizations/${paypalId(params.authorizationId, 'authorizationId')}/void`
      ),
    method: 'POST',
    headers: (params) =>
      paypalHeaders(params, { representation: true, requestId: params.requestId }),
  },
  transformResponse: async (response, params) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        authorizationId: String(params?.authorizationId ?? '').trim(),
        authorization:
          Object.keys(data).length > 0 ? pickPaypal(data, PAYPAL_AUTHORIZATION_PROPERTIES) : null,
      },
    }
  },
  outputs: {
    authorizationId: { type: 'string', description: 'ID of the voided authorization' },
    authorization: {
      type: 'object',
      description: 'The voided authorization, when PayPal returns it',
      nullable: true,
      properties: PAYPAL_AUTHORIZATION_PROPERTIES,
    },
  },
}
