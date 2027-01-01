import {
  PAYPAL_RETURN_ADDRESS_PARAM,
  paypalDisputeActionTool,
  paypalReturnAddress,
} from '@/tools/paypal/dispute_action'
import type { PaypalMakeDisputeOfferParams } from '@/tools/paypal/types'
import { paypalMoney, paypalText } from '@/tools/paypal/utils'

export const paypalMakeDisputeOfferTool = paypalDisputeActionTool<PaypalMakeDisputeOfferParams>({
  id: 'paypal_make_dispute_offer',
  name: 'PayPal Make Dispute Offer',
  description:
    "Offer the buyer a refund, return or replacement to resolve a dispute in the INQUIRY stage. A full REFUND offer closes the dispute at once; other offers wait for the buyer, and PayPal refunds automatically if they accept. The offer types open to you are in the dispute's allowed_response_options.",
  action: 'make-offer',
  params: {
    note: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Your note about the offer, up to 2000 characters',
    },
    offerType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'REFUND, REFUND_WITH_RETURN, REFUND_WITH_REPLACEMENT or REPLACEMENT_WITHOUT_REFUND',
    },
    offerAmount: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Amount offered, as a decimal such as 10.00, with currencyCode',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Three-letter currency code of offerAmount, such as USD',
    },
    invoiceId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Your own invoice ID to attach to the refund, up to 127 characters',
    },
    ...PAYPAL_RETURN_ADDRESS_PARAM,
  },
  body: (params) => ({
    note: paypalText(params.note),
    offer_type: paypalText(params.offerType)?.toUpperCase(),
    offer_amount: paypalMoney(params.offerAmount, params.currencyCode, 'offerAmount'),
    invoice_id: paypalText(params.invoiceId),
    return_shipping_address_info: paypalReturnAddress(params.returnShippingAddress),
  }),
  returnsWarnings: true,
})
