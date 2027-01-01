import { paypalSubscriptionActionTool } from '@/tools/paypal/subscription_action'

export const paypalActivateSubscriptionTool = paypalSubscriptionActionTool({
  id: 'paypal_activate_subscription',
  name: 'PayPal Activate Subscription',
  description: 'Activate a subscription, such as reactivating a suspended one so billing resumes.',
  action: 'activate',
  done: 'activated',
  reasonRequired: false,
  reasonDescription:
    'Why the subscription is being activated. Required when reactivating a suspended subscription',
})
