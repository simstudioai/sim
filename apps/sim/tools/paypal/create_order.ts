import { filterUndefined, toRecord } from '@sim/utils/object'
import { PAYPAL_ORDER_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCreateOrderParams, PaypalCreateOrderResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalLinkHref,
  paypalMoney,
  paypalRequestIdParam,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonArray, readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

const INTENTS = new Set(['CAPTURE', 'AUTHORIZE'])

/**
 * The Create Order body: the given purchase units, or one built from the amount fields, and the
 * given payment source, or a PayPal wallet one carrying the return and cancel URLs.
 */
function buildPaypalOrderBody(params: PaypalCreateOrderParams) {
  const intent = paypalText(params.intent)?.toUpperCase()
  if (!intent || !INTENTS.has(intent)) throw new Error('intent must be CAPTURE or AUTHORIZE')
  const purchaseUnits = readJsonArray(
    params.purchaseUnits,
    'purchaseUnits must be a JSON array'
  ) ?? [
    filterUndefined({
      reference_id: paypalText(params.referenceId),
      amount: paypalMoney(params.amount, params.currencyCode, 'amount'),
      description: paypalText(params.description),
      custom_id: paypalText(params.customId),
      invoice_id: paypalText(params.invoiceId),
    }),
  ]
  if (!purchaseUnits.length || purchaseUnits.some((unit) => !toRecord(unit).amount)) {
    throw new Error('Give an amount and currencyCode, or purchaseUnits with an amount each')
  }
  const experienceContext = filterUndefined({
    return_url: paypalText(params.returnUrl),
    cancel_url: paypalText(params.cancelUrl),
    brand_name: paypalText(params.brandName),
  })
  const paymentSource = readJsonObject(params.paymentSource, 'paymentSource must be a JSON object')
  if (paymentSource && Object.keys(experienceContext).length > 0) {
    throw new Error(
      'Set returnUrl, cancelUrl and brandName inside paymentSource.paypal.experience_context when paymentSource is given'
    )
  }
  return filterUndefined({
    intent,
    purchase_units: purchaseUnits,
    payment_source:
      paymentSource ??
      (Object.keys(experienceContext).length > 0
        ? { paypal: { experience_context: experienceContext } }
        : undefined),
  })
}

export const paypalCreateOrderTool: ToolConfig<PaypalCreateOrderParams, PaypalCreateOrderResponse> =
  {
    id: 'paypal_create_order',
    name: 'PayPal Create Order',
    description:
      'Create a Checkout order the payer approves on PayPal. Returns the order and the link to send the payer to; capture or authorize it after approval.',
    version: '1.0.0',
    effect: 'write',
    oauth: PAYPAL_OAUTH,
    errorExtractor: PAYPAL_ERROR_EXTRACTOR,
    params: {
      ...PAYPAL_AUTH_PARAMS,
      intent: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'CAPTURE to take payment as soon as the payer approves, or AUTHORIZE to hold it and capture later',
      },
      amount: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Order total as a decimal string, such as 25.00. Not needed with purchaseUnits',
      },
      currencyCode: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Three-letter ISO 4217 currency code, such as USD',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Purchase description shown to the payer (127 characters are kept)',
      },
      referenceId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your ID for the purchase unit',
      },
      customId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your reconciliation ID, shown in transaction and settlement reports',
      },
      invoiceId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Your invoice number for the order',
      },
      purchaseUnits: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Full purchase_units array, up to 10 units, each with amount {currency_code, value} and optional items, shipping, payee, invoice_id. Replaces the amount fields',
      },
      returnUrl: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Where PayPal sends the payer after approving',
      },
      cancelUrl: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Where PayPal sends the payer after cancelling',
      },
      brandName: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Business name shown on the PayPal checkout page',
      },
      paymentSource: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Full payment_source object, such as {"paypal": {"experience_context": {...}}} or a vaulted source. A vaulted source needs requestId',
      },
      ...paypalRequestIdParam(
        'Required when paymentSource uses a vaulted payment method. PayPal keeps keys for 6 hours.'
      ),
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) => paypalUrl(params.domain, '/v2/checkout/orders'),
      method: 'POST',
      headers: (params) =>
        paypalHeaders(params, { representation: true, requestId: params.requestId }),
      body: buildPaypalOrderBody,
    },
    transformResponse: async (response) => {
      const data = await readPaypalJson(response)
      return {
        success: true,
        output: {
          order: pickPaypal(data, PAYPAL_ORDER_PROPERTIES),
          approveUrl: paypalLinkHref(data.links, 'payer-action', 'approve'),
        },
      }
    },
    outputs: {
      order: { type: 'object', description: 'The order', properties: PAYPAL_ORDER_PROPERTIES },
      approveUrl: {
        type: 'string',
        description: 'Link to send the payer to so they can approve the order',
        nullable: true,
      },
    },
  }
