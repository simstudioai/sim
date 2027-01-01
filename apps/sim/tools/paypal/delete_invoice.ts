import type { PaypalInvoiceActionResponse, PaypalInvoiceIdParams } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalUrl,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalDeleteInvoiceTool: ToolConfig<
  PaypalInvoiceIdParams,
  PaypalInvoiceActionResponse
> = {
  id: 'paypal_delete_invoice',
  name: 'PayPal Delete Invoice',
  description:
    'Delete a draft or scheduled invoice. A sent invoice cannot be deleted; cancel it instead. Its invoice number can be reused.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    invoiceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the draft or scheduled invoice',
    },
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(params.domain, `/v2/invoicing/invoices/${paypalId(params.invoiceId, 'invoiceId')}`),
    method: 'DELETE',
    headers: (params) => paypalHeaders(params),
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { invoiceId: String(params?.invoiceId ?? '').trim(), success: true },
  }),
  outputs: {
    invoiceId: { type: 'string', description: 'ID of the invoice deleted' },
    success: { type: 'boolean', description: 'Whether PayPal deleted the invoice' },
  },
}
