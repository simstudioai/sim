import { paypalDisputeEvidenceTool } from '@/tools/paypal/dispute_action'

export const paypalAppealDisputeTool = paypalDisputeEvidenceTool({
  id: 'paypal_appeal_dispute',
  name: 'PayPal Appeal Dispute',
  description:
    "Appeal a dispute decided against you, with new evidence. Only possible when the dispute's links include appeal.",
  action: 'appeal',
})
