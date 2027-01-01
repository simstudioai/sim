import { paypalSubscriptionActionTool } from '@/tools/paypal/subscription_action'

export const paypalSuspendSubscriptionTool = paypalSubscriptionActionTool({
  id: 'paypal_suspend_subscription',
  name: 'PayPal Suspend Subscription',
  description:
    'Pause billing on an active subscription. Reactivate it later with Activate Subscription.',
  action: 'suspend',
  done: 'suspended',
  reasonRequired: true,
  reasonDescription: 'Why the subscription is being suspended',
})
