import { paypalSubscriptionActionTool } from '@/tools/paypal/subscription_action'

export const paypalCancelSubscriptionTool = paypalSubscriptionActionTool({
  id: 'paypal_cancel_subscription',
  name: 'PayPal Cancel Subscription',
  description: 'Cancel a subscription so it is no longer billed.',
  action: 'cancel',
  done: 'cancelled',
  reasonRequired: true,
  reasonDescription: 'Why the subscription is being cancelled',
})
