import { paypalPlanActionTool } from '@/tools/paypal/plan_action'

export const paypalDeactivatePlanTool = paypalPlanActionTool({
  id: 'paypal_deactivate_plan',
  name: 'PayPal Deactivate Plan',
  description: 'Deactivate a billing plan so it is no longer offered.',
  action: 'deactivate',
})
