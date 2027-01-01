import { paypalOrderActionTool } from '@/tools/paypal/order_action'

export const paypalAuthorizeOrderTool = paypalOrderActionTool({
  id: 'paypal_authorize_order',
  name: 'PayPal Authorize Order',
  description:
    'Hold payment for an order the payer approved, when the order intent is AUTHORIZE. Capture the authorization later; its ID is in purchase_units[0].payments.authorizations[0].id.',
  action: 'authorize',
})
