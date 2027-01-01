import { PAYPAL_INVOICE_PROPERTIES, PAYPAL_PAGE_TOTALS } from '@/tools/paypal/outputs'
import type { PaypalInvoiceListResponse, PaypalListInvoicesParams } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalPageParams,
  paypalPageQuery,
  paypalPageTotals,
  paypalText,
  paypalUrl,
  pickPaypalList,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalListInvoicesTool: ToolConfig<
  PaypalListInvoicesParams,
  PaypalInvoiceListResponse
> = {
  id: 'paypal_list_invoices',
  name: 'PayPal List Invoices',
  description: 'List invoices one page at a time. Use Search Invoices to filter.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    ...paypalPageParams(100, 20, 1000),
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'all (default) for full invoices, or none for IDs, status and key details only',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) => {
      const fields = paypalText(params.fields)?.toLowerCase()
      if (fields && fields !== 'all' && fields !== 'none') {
        throw new Error('fields must be all or none')
      }
      return paypalUrl(params.domain, '/v2/invoicing/invoices', {
        ...paypalPageQuery(params, 100, 1000),
        fields,
      })
    },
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
      description: 'Invoices on this page',
      items: { type: 'object', properties: PAYPAL_INVOICE_PROPERTIES },
    },
    ...PAYPAL_PAGE_TOTALS,
  },
}
