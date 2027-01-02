import { paypalDisputeActionTool } from '@/tools/paypal/dispute_action'
import type { PaypalProvideDisputeSupportingInfoParams } from '@/tools/paypal/types'
import { paypalRequiredText } from '@/tools/paypal/utils'

export const paypalProvideDisputeSupportingInfoTool =
  paypalDisputeActionTool<PaypalProvideDisputeSupportingInfoParams>({
    id: 'paypal_provide_dispute_supporting_info',
    name: 'PayPal Provide Dispute Supporting Info',
    description:
      "Send PayPal notes in your defense on a dispute in the CHARGEBACK, PRE_ARBITRATION or ARBITRATION stage. Only possible when the dispute's links include provide-supporting-info.",
    action: 'provide-supporting-info',
    params: {
      notes: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Notes that describe your defense, up to 2000 characters',
      },
    },
    body: (params) => ({ notes: paypalRequiredText(params.notes, 'notes') }),
    returnsWarnings: true,
  })
