import { filterUndefined } from '@sim/utils/object'
import type {
  PaypalRecordInvoicePaymentParams,
  PaypalRecordInvoicePaymentResponse,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalMoney,
  paypalText,
  paypalUrl,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

const METHODS = new Set([
  'BANK_TRANSFER',
  'CASH',
  'CHECK',
  'CREDIT_CARD',
  'DEBIT_CARD',
  'PAYPAL',
  'WIRE_TRANSFER',
  'OTHER',
])

export const paypalRecordInvoicePaymentTool: ToolConfig<
  PaypalRecordInvoicePaymentParams,
  PaypalRecordInvoicePaymentResponse
> = {
  id: 'paypal_record_invoice_payment',
  name: 'PayPal Record Invoice Payment',
  description:
    'Record a payment against an invoice, such as cash, a check, or a PayPal transaction given by its payment ID. The invoice becomes PAID, or PARTIALLY_PAID while money is still due.',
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
      description: 'Invoice ID',
    },
    paymentMethod: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'How it was paid: BANK_TRANSFER, CASH, CHECK, CREDIT_CARD, DEBIT_CARD, PAYPAL, WIRE_TRANSFER or OTHER',
    },
    amount: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Amount paid as a decimal string, at most the amount due. Leave empty to mark the whole invoice total paid',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Three-letter currency code of the amount, such as USD',
    },
    paymentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the PayPal payment transaction. Required when paymentMethod is PAYPAL',
    },
    paymentDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date paid (YYYY-MM-DD)',
    },
    note: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Note about the payment, such as a check number',
    },
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v2/invoicing/invoices/${paypalId(params.invoiceId, 'invoiceId')}/payments`
      ),
    method: 'POST',
    headers: (params) => paypalHeaders(params),
    body: (params) => {
      const method = paypalText(params.paymentMethod)?.toUpperCase()
      if (!method || !METHODS.has(method)) {
        throw new Error(`paymentMethod must be one of ${[...METHODS].join(', ')}`)
      }
      const paymentId = paypalText(params.paymentId)
      if (method === 'PAYPAL' && !paymentId) {
        throw new Error('paymentId is required when paymentMethod is PAYPAL')
      }
      return filterUndefined({
        method,
        payment_id: paymentId,
        payment_date: paypalText(params.paymentDate),
        amount: paypalMoney(params.amount, params.currencyCode, 'amount'),
        note: paypalText(params.note),
      })
    },
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: { paymentId: typeof data.payment_id === 'string' ? data.payment_id : null },
    }
  },
  outputs: {
    paymentId: {
      type: 'string',
      description: 'ID of the recorded payment',
      nullable: true,
    },
  },
}
