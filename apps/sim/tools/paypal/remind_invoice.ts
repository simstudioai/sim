import { paypalInvoiceNotifyActionTool } from '@/tools/paypal/invoice_notification'

export const paypalRemindInvoiceTool = paypalInvoiceNotifyActionTool({
  id: 'paypal_remind_invoice',
  name: 'PayPal Remind Invoice',
  description:
    'Send a payment reminder for a sent invoice that is not fully paid. PayPal allows 2 reminders a day.',
  action: 'remind',
  invoiceIdDescription: 'ID of the invoice reminded',
  successDescription: 'Whether PayPal sent the reminder',
})
