import {
  PAYPAL_INVOICE_NOTIFICATION_PARAMS,
  paypalInvoiceNotification,
} from '@/tools/paypal/invoice_notification'
import type {
  PaypalInvoiceNotificationParams,
  PaypalSendInvoiceResponse,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { OutputProperty, ToolConfig } from '@/tools/types'

const LINK_PROPERTIES = {
  href: { type: 'string', description: 'Link URL' },
  rel: { type: 'string', description: 'Link relation' },
  method: { type: 'string', description: 'HTTP method of the linked call', optional: true },
} as const satisfies Record<string, OutputProperty>

export const paypalSendInvoiceTool: ToolConfig<
  PaypalInvoiceNotificationParams,
  PaypalSendInvoiceResponse
> = {
  id: 'paypal_send_invoice',
  name: 'PayPal Send Invoice',
  description:
    'Send a draft invoice so it can be paid. An invoice dated in the future is scheduled to send on that date. Sending again has no effect.',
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
        `/v2/invoicing/invoices/${paypalId(params.invoiceId, 'invoiceId')}/send`
      ),
    method: 'POST',
    headers: (params) => paypalHeaders(params),
    body: paypalInvoiceNotification,
  },
  transformResponse: async (response, params) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        invoiceId: String(params?.invoiceId ?? '').trim(),
        scheduled: response.status === 202,
        link: typeof data.href === 'string' ? pickPaypal(data, LINK_PROPERTIES) : null,
      },
    }
  },
  outputs: {
    invoiceId: { type: 'string', description: 'ID of the invoice sent' },
    scheduled: {
      type: 'boolean',
      description: 'True when the invoice date is in the future and sending was scheduled',
    },
    link: {
      type: 'object',
      description: 'Link to the invoice PayPal returns, such as the payer view',
      nullable: true,
      properties: LINK_PROPERTIES,
    },
  },
}
