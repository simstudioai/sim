import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_CAPTURE_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCaptureAuthorizationParams, PaypalCaptureResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalBoolean,
  paypalHeaders,
  paypalId,
  paypalMoney,
  paypalRequestIdParam,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalCaptureAuthorizationTool: ToolConfig<
  PaypalCaptureAuthorizationParams,
  PaypalCaptureResponse
> = {
  id: 'paypal_capture_authorization',
  name: 'PayPal Capture Authorization',
  description:
    'Take payment on an authorized payment, in full or in part. Leave the amount empty to capture the full authorized amount.',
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
    amount: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Amount to capture as a decimal string. Leave empty for the full amount',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Three-letter currency code of the amount, such as USD',
    },
    finalCapture: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether this is the last capture; true releases the rest of the authorization',
    },
    invoiceId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Your invoice number for this capture',
    },
    noteToPayer: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Note shown in the payer transaction history and email',
    },
    softDescriptor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text on the payer statement',
    },
    ...paypalRequestIdParam(),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v2/payments/authorizations/${paypalId(params.authorizationId, 'authorizationId')}/capture`
      ),
    method: 'POST',
    headers: (params) =>
      paypalHeaders(params, { representation: true, requestId: params.requestId }),
    body: (params) =>
      filterUndefined({
        amount: paypalMoney(params.amount, params.currencyCode, 'amount'),
        final_capture: paypalBoolean(params.finalCapture),
        invoice_id: paypalText(params.invoiceId),
        note_to_payer: paypalText(params.noteToPayer),
        soft_descriptor: paypalText(params.softDescriptor),
      }),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { capture: pickPaypal(data, PAYPAL_CAPTURE_PROPERTIES) } }
  },
  outputs: {
    capture: {
      type: 'object',
      description: 'The new capture',
      properties: PAYPAL_CAPTURE_PROPERTIES,
    },
  },
}
