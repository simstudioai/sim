import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_REFUND_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalRefundCaptureParams, PaypalRefundResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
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

export const paypalRefundCaptureTool: ToolConfig<PaypalRefundCaptureParams, PaypalRefundResponse> =
  {
    id: 'paypal_refund_capture',
    name: 'PayPal Refund Capture',
    description:
      'Refund a captured payment, in full or in part. Leave the amount empty for a full refund.',
    version: '1.0.0',
    effect: 'write',
    oauth: PAYPAL_OAUTH,
    errorExtractor: PAYPAL_ERROR_EXTRACTOR,
    params: {
      ...PAYPAL_AUTH_PARAMS,
      captureId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Capture ID of the payment to refund',
      },
      amount: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Amount to refund as a decimal string. Leave empty for a full refund',
      },
      currencyCode: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Three-letter currency code of the amount, such as USD',
      },
      noteToPayer: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Reason shown in the payer transaction history and email',
      },
      invoiceId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your invoice number for the refund',
      },
      customId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your reconciliation ID for the refund',
      },
      ...paypalRequestIdParam(),
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(
          params.domain,
          `/v2/payments/captures/${paypalId(params.captureId, 'captureId')}/refund`
        ),
      method: 'POST',
      headers: (params) =>
        paypalHeaders(params, { representation: true, requestId: params.requestId }),
      body: (params) =>
        filterUndefined({
          amount: paypalMoney(params.amount, params.currencyCode, 'amount'),
          note_to_payer: paypalText(params.noteToPayer),
          invoice_id: paypalText(params.invoiceId),
          custom_id: paypalText(params.customId),
        }),
    },
    transformResponse: async (response) => {
      const data = await readPaypalJson(response)
      return { success: true, output: { refund: pickPaypal(data, PAYPAL_REFUND_PROPERTIES) } }
    },
    outputs: {
      refund: { type: 'object', description: 'The refund', properties: PAYPAL_REFUND_PROPERTIES },
    },
  }
