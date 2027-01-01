import { paypalDisputeEvidenceTool } from '@/tools/paypal/dispute_action'

export const paypalProvideDisputeEvidenceTool = paypalDisputeEvidenceTool({
  id: 'paypal_provide_dispute_evidence',
  name: 'PayPal Provide Dispute Evidence',
  description:
    "Send evidence on a dispute waiting for your response, such as proof of delivery with a tracking number or proof of refund with a refund ID. Only possible when the dispute's links include provide-evidence.",
  action: 'provide-evidence',
})
