import { paypalDisputeActionTool } from '@/tools/paypal/dispute_action'
import type { PaypalAcknowledgeDisputeReturnParams } from '@/tools/paypal/types'
import { paypalText } from '@/tools/paypal/utils'

export const paypalAcknowledgeDisputeReturnTool =
  paypalDisputeActionTool<PaypalAcknowledgeDisputeReturnParams>({
    id: 'paypal_acknowledge_dispute_return',
    name: 'PayPal Acknowledge Returned Item',
    description:
      "Tell PayPal whether the buyer's returned item arrived, on a MERCHANDISE_OR_SERVICE_NOT_AS_DESCRIBED dispute. The acknowledgement types open to you are in the dispute's allowed_response_options.",
    action: 'acknowledge-return-item',
    params: {
      acknowledgementType: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'ITEM_RECEIVED, ITEM_NOT_RECEIVED, DAMAGED, EMPTY_PACKAGE_OR_DIFFERENT or MISSING_ITEMS',
      },
      note: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your note, up to 2000 characters. PayPal sees it; the buyer does not',
      },
    },
    body: (params) => ({
      acknowledgement_type: paypalText(params.acknowledgementType)?.toUpperCase(),
      note: paypalText(params.note),
    }),
    returnsWarnings: true,
  })
