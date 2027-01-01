import type { PaypalAuthParams, PaypalGenerateInvoiceNumberResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalUrl,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalGenerateInvoiceNumberTool: ToolConfig<
  PaypalAuthParams,
  PaypalGenerateInvoiceNumberResponse
> = {
  id: 'paypal_generate_invoice_number',
  name: 'PayPal Generate Invoice Number',
  description:
    'Get the next invoice number: your last invoice number with its number part increased by one, such as INVOICE-1235 after INVOICE-1234.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: { ...PAYPAL_AUTH_PARAMS },
  request: {
    ...PAYPAL_WRITE,
    url: (params) => paypalUrl(params.domain, '/v2/invoicing/generate-next-invoice-number'),
    method: 'POST',
    headers: (params) => paypalHeaders(params),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        invoiceNumber: typeof data.invoice_number === 'string' ? data.invoice_number : null,
      },
    }
  },
  outputs: {
    invoiceNumber: { type: 'string', description: 'The next invoice number', nullable: true },
  },
}
