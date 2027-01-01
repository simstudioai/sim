import { paypalPlanActionTool } from '@/tools/paypal/plan_action'

export const paypalActivatePlanTool = paypalPlanActionTool({
  id: 'paypal_activate_plan',
  name: 'PayPal Activate Plan',
  description: 'Activate a billing plan so new subscriptions can be created on it.',
  action: 'activate',
})
