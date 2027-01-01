import {
  PAYPAL_RETURN_ADDRESS_PARAM,
  paypalDisputeActionTool,
  paypalReturnAddress,
} from '@/tools/paypal/dispute_action'
import type { PaypalAcceptDisputeClaimParams } from '@/tools/paypal/types'
import { paypalMoney, paypalRequiredText, paypalText } from '@/tools/paypal/utils'

export const paypalAcceptDisputeClaimTool = paypalDisputeActionTool<PaypalAcceptDisputeClaimParams>(
  {
    id: 'paypal_accept_dispute_claim',
    name: 'PayPal Accept Dispute Claim',
    description:
      "Accept liability for a dispute so it closes in the buyer's favor and PayPal refunds them from your balance. The accept types open to you are in the dispute's allowed_response_options.",
    action: 'accept-claim',
    params: {
      note: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Your note about accepting the claim, up to 2000 characters. PayPal sees it; the buyer does not',
      },
      acceptClaimType: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'How to settle: REFUND, REFUND_WITH_RETURN or PARTIAL_REFUND (with refundAmount)',
      },
      acceptClaimReason: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Why you accept: DID_NOT_SHIP_ITEM, TOO_TIME_CONSUMING, LOST_IN_MAIL, NOT_ABLE_TO_WIN, COMPANY_POLICY or REASON_NOT_SET',
      },
      refundAmount: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Amount you agree to refund, as a decimal such as 10.00, with currencyCode. Less than the buyer asked for waits for the buyer to accept',
      },
      currencyCode: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Three-letter currency code of refundAmount, such as USD',
      },
      invoiceId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your own invoice ID to attach to the refund, up to 127 characters',
      },
      ...PAYPAL_RETURN_ADDRESS_PARAM,
    },
    body: (params) => {
      const acceptClaimType = paypalText(params.acceptClaimType)?.toUpperCase()
      const refundAmount = paypalMoney(params.refundAmount, params.currencyCode, 'refundAmount')
      if (acceptClaimType === 'PARTIAL_REFUND' && !refundAmount) {
        throw new Error('A partial refund needs refundAmount')
      }
      return {
        note: paypalRequiredText(params.note, 'note'),
        accept_claim_type: acceptClaimType,
        accept_claim_reason: paypalText(params.acceptClaimReason)?.toUpperCase(),
        refund_amount: refundAmount,
        invoice_id: paypalText(params.invoiceId),
        return_shipping_address_info: paypalReturnAddress(params.returnShippingAddress),
      }
    },
    returnsWarnings: true,
  }
)
