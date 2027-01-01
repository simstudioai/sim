import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCreatePayoutParams, PaypalCreatePayoutResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalMoney,
  paypalRequestIdParam,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonArray } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

const RECIPIENT_TYPES = new Set(['EMAIL', 'PHONE', 'PAYPAL_ID', 'USER_HANDLE'])

/** The payout items given, or one built from the single-recipient fields. */
function payoutItems(params: PaypalCreatePayoutParams, recipientType?: string): unknown[] {
  const items = readJsonArray(params.items, 'items must be a JSON array')
  if (items) {
    if (!items.length) throw new Error('items must list at least one payout')
    return items
  }
  const receiver = paypalText(params.receiver)
  const money = paypalMoney(params.amount, params.currencyCode, 'amount')
  if (!receiver || !money) {
    throw new Error('Give a receiver, amount and currencyCode, or an items array')
  }
  return [
    filterUndefined({
      receiver,
      amount: { value: money.value, currency: money.currency_code },
      note: paypalText(params.note),
      // PayPal sends to a PayPal wallet unless told otherwise, and a Venmo username only exists on Venmo.
      recipient_wallet: recipientType === 'USER_HANDLE' ? 'VENMO' : undefined,
    }),
  ]
}

export const paypalCreatePayoutTool: ToolConfig<
  PaypalCreatePayoutParams,
  PaypalCreatePayoutResponse
> = {
  id: 'paypal_create_payout',
  name: 'PayPal Create Payout',
  description:
    'Send money from your PayPal balance to one or more people by email, phone, PayPal ID or Venmo username. Payouts are processed in the background; check them with Get Payout Batch.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    receiver: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'For one payout: the recipient email, phone number, PayPal ID or Venmo username (set recipientType to match)',
    },
    amount: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'For one payout: the amount as a decimal string, such as 50.00',
    },
    currencyCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'For one payout: the three-letter currency code, such as USD',
    },
    note: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'For one payout: a note to the recipient',
    },
    items: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Payouts to send, replacing the single-payout fields: [{"receiver": "a@example.com", "amount": {"value": "10.00", "currency": "USD"}, "note": "Thanks", "sender_item_id": "item-1", "recipient_type": "EMAIL"}]',
    },
    recipientType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'What receivers are, for every item without its own recipient_type: EMAIL (default), PHONE, PAYPAL_ID or USER_HANDLE (a Venmo username)',
    },
    senderBatchId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Your batch ID. PayPal refuses a batch ID used in the last 30 days, so retrying with the same ID never pays twice',
    },
    emailSubject: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subject of the email recipients get',
    },
    emailMessage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message of the email recipients get',
    },
    ...paypalRequestIdParam('PayPal keeps keys for 30 days.'),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) => paypalUrl(params.domain, '/v1/payments/payouts'),
    method: 'POST',
    headers: (params) => paypalHeaders(params, { requestId: params.requestId }),
    body: (params) => {
      const recipientType = paypalText(params.recipientType)?.toUpperCase()
      if (recipientType && !RECIPIENT_TYPES.has(recipientType)) {
        throw new Error('recipientType must be EMAIL, PHONE, PAYPAL_ID or USER_HANDLE')
      }
      return {
        sender_batch_header: filterUndefined({
          sender_batch_id: paypalText(params.senderBatchId),
          recipient_type: recipientType ?? 'EMAIL',
          email_subject: paypalText(params.emailSubject),
          email_message: paypalText(params.emailMessage),
        }),
        items: payoutItems(params, recipientType),
      }
    },
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: { batchHeader: pickPaypal(data.batch_header, PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES) },
    }
  },
  outputs: {
    batchHeader: {
      type: 'object',
      description: 'The new batch: payout_batch_id and batch_status (usually PENDING)',
      properties: PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES,
    },
  },
}
