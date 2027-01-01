import { filterUndefined } from '@sim/utils/object'
import type {
  PaypalInvoiceActionResponse,
  PaypalInvoiceNotificationParams,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalBoolean,
  paypalHeaders,
  paypalId,
  paypalList,
  paypalUrl,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * The params of Send, Remind and Cancel Invoice. PayPal ignores a caller's email subject and
 * note on these calls and always sends its own, so neither is offered.
 */
export const PAYPAL_INVOICE_NOTIFICATION_PARAMS = {
  invoiceId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Invoice ID',
  },
  sendToRecipient: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email the recipient (default true)',
  },
  sendToInvoicer: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email a copy to you, the merchant (default false)',
  },
  additionalRecipients: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'More email addresses to copy, comma-separated',
  },
} as const satisfies ToolConfig['params']

export function paypalInvoiceNotification(params: PaypalInvoiceNotificationParams) {
  return filterUndefined({
    send_to_recipient: paypalBoolean(params.sendToRecipient),
    send_to_invoicer: paypalBoolean(params.sendToInvoicer),
    additional_recipients: paypalList(params.additionalRecipients),
  })
}

/** Remind and Cancel Invoice notify the recipient and answer with no body. */
export function paypalInvoiceNotifyActionTool(definition: {
  id: string
  name: string
  description: string
  action: 'remind' | 'cancel'
  invoiceIdDescription: string
  successDescription: string
}): ToolConfig<PaypalInvoiceNotificationParams, PaypalInvoiceActionResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
    oauth: PAYPAL_OAUTH,
    errorExtractor: PAYPAL_ERROR_EXTRACTOR,
    params: { ...PAYPAL_AUTH_PARAMS, ...PAYPAL_INVOICE_NOTIFICATION_PARAMS },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(
          params.domain,
          `/v2/invoicing/invoices/${paypalId(params.invoiceId, 'invoiceId')}/${definition.action}`
        ),
      method: 'POST',
      headers: (params) => paypalHeaders(params),
      body: paypalInvoiceNotification,
    },
    transformResponse: async (_response, params) => ({
      success: true,
      output: { invoiceId: String(params?.invoiceId ?? '').trim(), success: true },
    }),
    outputs: {
      invoiceId: { type: 'string', description: definition.invoiceIdDescription },
      success: { type: 'boolean', description: definition.successDescription },
    },
  }
}
