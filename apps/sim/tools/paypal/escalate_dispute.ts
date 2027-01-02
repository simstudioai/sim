import { paypalDisputeActionTool } from '@/tools/paypal/dispute_action'
import type { PaypalEscalateDisputeParams } from '@/tools/paypal/types'
import { paypalText } from '@/tools/paypal/utils'

export const paypalEscalateDisputeTool = paypalDisputeActionTool<PaypalEscalateDisputeParams>({
  id: 'paypal_escalate_dispute',
  name: 'PayPal Escalate Dispute',
  description:
    'Escalate a dispute in the INQUIRY stage to a PayPal claim, so PayPal reviews it and decides.',
  action: 'escalate',
  params: {
    note: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Your note about why you escalate, up to 2000 characters',
    },
  },
  body: (params) => ({ note: paypalText(params.note) }),
  returnsWarnings: false,
})
