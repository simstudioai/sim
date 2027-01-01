import { paypalInvoiceNotifyActionTool } from '@/tools/paypal/invoice_notification'

export const paypalCancelInvoiceTool = paypalInvoiceNotifyActionTool({
  id: 'paypal_cancel_invoice',
  name: 'PayPal Cancel Invoice',
  description:
    'Cancel a sent invoice so it can no longer be paid, and tell the recipient. Delete a draft instead.',
  action: 'cancel',
  invoiceIdDescription: 'ID of the invoice cancelled',
  successDescription: 'Whether PayPal cancelled the invoice',
})
