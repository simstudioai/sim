import { PAYPAL_INVOICE_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalInvoiceIdParams, PaypalInvoiceResponse } from '@/tools/paypal/types'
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

export const paypalGetInvoiceTool: ToolConfig<PaypalInvoiceIdParams, PaypalInvoiceResponse> = {
  id: 'paypal_get_invoice',
  name: 'PayPal Get Invoice',
  description:
    'Read an invoice by ID, with its status, recipients, line items, amounts due and payments.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    invoiceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Invoice ID, such as INV2-Z56S-5LLA-Q52L-CPZ5',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v2/invoicing/invoices/${paypalId(params.invoiceId, 'invoiceId')}`),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { invoice: pickPaypal(data, PAYPAL_INVOICE_PROPERTIES) } }
  },
  outputs: {
    invoice: { type: 'object', description: 'The invoice', properties: PAYPAL_INVOICE_PROPERTIES },
  },
}
