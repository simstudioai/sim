import { PAYPAL_CAPTURE_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCaptureIdParams, PaypalCaptureResponse } from '@/tools/paypal/types'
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

export const paypalGetCaptureTool: ToolConfig<PaypalCaptureIdParams, PaypalCaptureResponse> = {
  id: 'paypal_get_capture',
  name: 'PayPal Get Capture',
  description:
    'Read a captured payment by ID, with its status, amount and the PayPal fee and net amount.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    captureId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Capture ID, from a captured order or authorization',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v2/payments/captures/${paypalId(params.captureId, 'captureId')}`),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { capture: pickPaypal(data, PAYPAL_CAPTURE_PROPERTIES) } }
  },
  outputs: {
    capture: {
      type: 'object',
      description: 'The captured payment',
      properties: PAYPAL_CAPTURE_PROPERTIES,
    },
  },
}
