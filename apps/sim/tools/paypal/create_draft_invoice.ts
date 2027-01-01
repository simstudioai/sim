import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_INVOICE_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCreateDraftInvoiceParams, PaypalInvoiceResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonArray, readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

const TERM_TYPES = new Set([
  'DUE_ON_RECEIPT',
  'DUE_ON_DATE_SPECIFIED',
  'NET_10',
  'NET_15',
  'NET_30',
  'NET_45',
  'NET_60',
  'NET_90',
  'NO_DUE_DATE',
])

function buildPaypalInvoice(params: PaypalCreateDraftInvoiceParams) {
  const currencyCode = paypalText(params.currencyCode)?.toUpperCase()
  if (!currencyCode || !/^[A-Z]{3}$/.test(currencyCode)) {
    throw new Error('currencyCode must be a three-letter ISO 4217 code such as USD')
  }
  const items = readJsonArray(params.items, 'items must be a JSON array')
  if (!items?.length) throw new Error('items must list at least one line item')
  const termType = paypalText(params.termType)?.toUpperCase()
  if (termType && !TERM_TYPES.has(termType)) {
    throw new Error(`termType must be one of ${[...TERM_TYPES].join(', ')}`)
  }
  const dueDate = paypalText(params.dueDate)
  const paymentTerm = filterUndefined({
    term_type: termType ?? (dueDate ? 'DUE_ON_DATE_SPECIFIED' : undefined),
    due_date: dueDate,
  })
  const name = filterUndefined({
    given_name: paypalText(params.recipientGivenName),
    surname: paypalText(params.recipientSurname),
  })
  const billingInfo = filterUndefined({
    email_address: paypalText(params.recipientEmail),
    name: Object.keys(name).length > 0 ? name : undefined,
  })
  return filterUndefined({
    detail: filterUndefined({
      currency_code: currencyCode,
      invoice_number: paypalText(params.invoiceNumber),
      invoice_date: paypalText(params.invoiceDate),
      reference: paypalText(params.reference),
      note: paypalText(params.note),
      terms_and_conditions: paypalText(params.termsAndConditions),
      memo: paypalText(params.memo),
      payment_term: Object.keys(paymentTerm).length > 0 ? paymentTerm : undefined,
    }),
    invoicer: readJsonObject(params.invoicer, 'invoicer must be a JSON object'),
    primary_recipients:
      Object.keys(billingInfo).length > 0 ? [{ billing_info: billingInfo }] : undefined,
    items,
  })
}

export const paypalCreateDraftInvoiceTool: ToolConfig<
  PaypalCreateDraftInvoiceParams,
  PaypalInvoiceResponse
> = {
  id: 'paypal_create_draft_invoice',
  name: 'PayPal Create Draft Invoice',
  description:
    'Create a draft invoice. Nothing is sent to the recipient until Send Invoice is called on it.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    currencyCode: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Invoice currency, a three-letter ISO 4217 code such as USD',
    },
    items: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Line items: [{"name": "Consulting", "quantity": "2", "unit_amount": {"currency_code": "USD", "value": "150.00"}, "description": "...", "tax": {"name": "Sales tax", "percent": "8.25"}, "unit_of_measure": "HOURS"}]',
    },
    recipientEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address of the person billed',
    },
    recipientGivenName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'First name of the person billed',
    },
    recipientSurname: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last name of the person billed',
    },
    invoiceNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Invoice number. Defaults to the next number after your last invoice',
    },
    invoiceDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Invoice date (YYYY-MM-DD). A future date schedules the invoice when sent',
    },
    termType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Payment term: DUE_ON_RECEIPT, DUE_ON_DATE_SPECIFIED, NET_10, NET_15, NET_30, NET_45, NET_60, NET_90 or NO_DUE_DATE',
    },
    dueDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Due date (YYYY-MM-DD), for DUE_ON_DATE_SPECIFIED',
    },
    reference: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reference, such as a purchase order number',
    },
    note: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Note to the recipient, also shown in the invoice email',
    },
    termsAndConditions: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Terms and conditions, such as a return or cancellation policy',
    },
    memo: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Private bookkeeping memo the recipient does not see',
    },
    invoicer: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Your business details shown on the invoice, such as {"business_name": "Acme", "email_address": "billing@acme.com", "website": "https://acme.com"}',
    },
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) => paypalUrl(params.domain, '/v2/invoicing/invoices'),
    method: 'POST',
    headers: (params) => paypalHeaders(params, { representation: true }),
    body: buildPaypalInvoice,
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { invoice: pickPaypal(data, PAYPAL_INVOICE_PROPERTIES) } }
  },
  outputs: {
    invoice: {
      type: 'object',
      description: 'The draft invoice',
      properties: PAYPAL_INVOICE_PROPERTIES,
    },
  },
}
