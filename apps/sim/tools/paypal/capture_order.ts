import { paypalOrderActionTool } from '@/tools/paypal/order_action'

export const paypalCaptureOrderTool = paypalOrderActionTool({
  id: 'paypal_capture_order',
  name: 'PayPal Capture Order',
  description:
    'Take payment for an order the payer approved, when the order intent is CAPTURE. The capture ID is in purchase_units[0].payments.captures[0].id.',
  action: 'capture',
})
