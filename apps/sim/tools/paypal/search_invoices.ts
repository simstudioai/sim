import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_INVOICE_PROPERTIES, PAYPAL_PAGE_TOTALS } from '@/tools/paypal/outputs'
import type { PaypalInvoiceListResponse, PaypalSearchInvoicesParams } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalList,
  paypalPageParams,
  paypalPageQuery,
  paypalPageTotals,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

export const paypalSearchInvoicesTool: ToolConfig<
  PaypalSearchInvoicesParams,
  PaypalInvoiceListResponse
> = {
  id: 'paypal_search_invoices',
  name: 'PayPal Search Invoices',
  description:
    'Find invoices by recipient, invoice number, status, currency, amount or date range, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    recipientEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices billed to this email address',
    },
    invoiceNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only the invoice with this number',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only these statuses, comma-separated, such as SENT,UNPAID,PARTIALLY_PAID,PAID,CANCELLED,DRAFT',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices in this currency, such as USD',
    },
    filters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'More search fields, such as {"total_amount_range": {"lower_amount": {"currency_code": "USD", "value": "100.00"}, "upper_amount": {"currency_code": "USD", "value": "500.00"}}, "due_date_range": {"start": "2025-01-01", "end": "2025-01-31"}, "recipient_business_name": "Acme", "archived": false}',
    },
    ...paypalPageParams(100, 20, 1000),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(params.domain, '/v2/invoicing/search-invoices', paypalPageQuery(params, 100, 1000)),
    method: 'POST',
    headers: (params) => paypalHeaders(params),
    body: (params) => ({
      ...readJsonObject(params.filters, 'filters must be a JSON object'),
      ...filterUndefined({
        recipient_email: paypalText(params.recipientEmail),
        invoice_number: paypalText(params.invoiceNumber),
        status: paypalList(params.status)?.map((status) => status.toUpperCase()),
        currency_code: paypalText(params.currencyCode)?.toUpperCase(),
      }),
    }),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        invoices: pickPaypalList(data.items, PAYPAL_INVOICE_PROPERTIES),
        ...paypalPageTotals(data),
      },
    }
  },
  outputs: {
    invoices: {
      type: 'array',
      description: 'Matching invoices on this page',
      items: { type: 'object', properties: PAYPAL_INVOICE_PROPERTIES },
    },
    ...PAYPAL_PAGE_TOTALS,
  },
}
