import { paypalDisputeActionTool } from '@/tools/paypal/dispute_action'
import type { PaypalSendDisputeMessageParams } from '@/tools/paypal/types'
import { paypalRequiredText } from '@/tools/paypal/utils'

export const paypalSendDisputeMessageTool = paypalDisputeActionTool<PaypalSendDisputeMessageParams>(
  {
    id: 'paypal_send_dispute_message',
    name: 'PayPal Send Dispute Message',
    description:
      "Send the buyer a message on a dispute in the INQUIRY stage. Only possible when the dispute's links include send-message.",
    action: 'send-message',
    params: {
      message: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Message to the buyer, up to 2000 characters',
      },
    },
    body: (params) => ({ message: paypalRequiredText(params.message, 'message') }),
    returnsWarnings: true,
  }
)
