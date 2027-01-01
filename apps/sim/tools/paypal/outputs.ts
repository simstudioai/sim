import type { OutputProperty } from '@/tools/types'

/**
 * Output shapes of the PayPal resources, under PayPal's own snake_case field names, taken from
 * PayPal's published OpenAPI specifications
 * (https://github.com/paypal/paypal-rest-api-specifications). PayPal leaves out most fields it
 * has no value for, so every field it does not mark required is optional.
 */

const MONEY_PROPERTIES = {
  currency_code: { type: 'string', description: 'Three-letter ISO 4217 currency code' },
  value: { type: 'string', description: 'Amount as a decimal string, such as 10.00' },
} as const satisfies Record<string, OutputProperty>

function money(description: string, optional = true): OutputProperty {
  return { type: 'object', description, optional, properties: MONEY_PROPERTIES }
}

/** Payouts v1 names the currency `currency` rather than `currency_code`. */
function payoutMoney(description: string, optional = true): OutputProperty {
  return {
    type: 'object',
    description,
    optional,
    properties: {
      currency: { type: 'string', description: 'Three-letter ISO 4217 currency code' },
      value: { type: 'string', description: 'Amount as a decimal string' },
    },
  }
}

/** One HATEOAS link (`link_description`). */
export const PAYPAL_LINK_PROPERTIES = {
  href: { type: 'string', description: 'Link URL' },
  rel: { type: 'string', description: 'Link relation, such as self, approve or capture' },
  method: { type: 'string', description: 'HTTP method of the linked call', optional: true },
} as const satisfies Record<string, OutputProperty>

const LINKS: OutputProperty = {
  type: 'array',
  description: 'Related HATEOAS links',
  optional: true,
  items: { type: 'object', properties: PAYPAL_LINK_PROPERTIES },
}

const PARTY_PROPERTIES = {
  email_address: { type: 'string', description: 'Email address', optional: true },
  merchant_id: { type: 'string', description: 'PayPal merchant account ID', optional: true },
} as const satisfies Record<string, OutputProperty>

const SELLER_PROTECTION: OutputProperty = {
  type: 'object',
  description: 'Seller protection for the payment',
  optional: true,
  properties: {
    status: { type: 'string', description: 'ELIGIBLE, PARTIALLY_ELIGIBLE or NOT_ELIGIBLE' },
    dispute_categories: {
      type: 'array',
      description: 'Covered dispute categories: ITEM_NOT_RECEIVED, UNAUTHORIZED_TRANSACTION',
      optional: true,
      items: { type: 'string' },
    },
  },
}

const STATUS_DETAILS: OutputProperty = {
  type: 'object',
  description: 'Why the status is pending or denied',
  optional: true,
  properties: { reason: { type: 'string', description: 'Reason code' } },
}

const SUPPLEMENTARY_DATA: OutputProperty = {
  type: 'json',
  description: 'Related IDs, such as related_ids.order_id and related_ids.authorization_id',
  optional: true,
}

const TIMESTAMPS = {
  create_time: { type: 'string', description: 'When it was created', optional: true },
  update_time: { type: 'string', description: 'When it was last updated', optional: true },
} as const satisfies Record<string, OutputProperty>

/** An authorized payment (Payments v2 `authorization`). */
export const PAYPAL_AUTHORIZATION_PROPERTIES = {
  id: { type: 'string', description: 'Authorization ID' },
  status: {
    type: 'string',
    description: 'CREATED, CAPTURED, DENIED, PARTIALLY_CAPTURED, VOIDED or PENDING',
    optional: true,
  },
  status_details: STATUS_DETAILS,
  amount: money('Authorized amount'),
  invoice_id: { type: 'string', description: 'Your invoice number', optional: true },
  custom_id: { type: 'string', description: 'Your reconciliation ID', optional: true },
  seller_protection: SELLER_PROTECTION,
  expiration_time: {
    type: 'string',
    description: 'When the authorization expires',
    optional: true,
  },
  supplementary_data: SUPPLEMENTARY_DATA,
  payee: {
    type: 'object',
    description: 'Merchant paid',
    optional: true,
    properties: PARTY_PROPERTIES,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

const RECEIVABLE_BREAKDOWN: OutputProperty = {
  type: 'object',
  description: 'Gross amount, PayPal fee and net amount',
  optional: true,
  properties: {
    gross_amount: money('Gross amount', false),
    paypal_fee: money('PayPal fee'),
    net_amount: money('Net amount after fees'),
    receivable_amount: money('Amount received in the receivable currency'),
  },
}

/** A captured payment (Payments v2 `capture`). */
export const PAYPAL_CAPTURE_PROPERTIES = {
  id: { type: 'string', description: 'Capture ID, used to refund the payment' },
  status: {
    type: 'string',
    description: 'COMPLETED, DECLINED, PARTIALLY_REFUNDED, PENDING, REFUNDED or FAILED',
    optional: true,
  },
  status_details: STATUS_DETAILS,
  amount: money('Captured amount'),
  invoice_id: { type: 'string', description: 'Your invoice number', optional: true },
  custom_id: { type: 'string', description: 'Your reconciliation ID', optional: true },
  seller_protection: SELLER_PROTECTION,
  final_capture: {
    type: 'boolean',
    description: 'Whether no further captures can be made on the authorization',
    optional: true,
  },
  seller_receivable_breakdown: RECEIVABLE_BREAKDOWN,
  disbursement_mode: { type: 'string', description: 'INSTANT or DELAYED', optional: true },
  supplementary_data: SUPPLEMENTARY_DATA,
  payee: {
    type: 'object',
    description: 'Merchant paid',
    optional: true,
    properties: PARTY_PROPERTIES,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

/** A refund (Payments v2 `refund`). */
export const PAYPAL_REFUND_PROPERTIES = {
  id: { type: 'string', description: 'Refund ID' },
  status: {
    type: 'string',
    description: 'CANCELLED, FAILED, PENDING or COMPLETED',
    optional: true,
  },
  status_details: STATUS_DETAILS,
  amount: money('Refunded amount'),
  invoice_id: { type: 'string', description: 'Your invoice number', optional: true },
  custom_id: { type: 'string', description: 'Your reconciliation ID', optional: true },
  acquirer_reference_number: {
    type: 'string',
    description: 'Card network reference for the refund',
    optional: true,
  },
  note_to_payer: { type: 'string', description: 'Reason shown to the payer', optional: true },
  seller_payable_breakdown: {
    type: 'object',
    description: 'Gross refund, PayPal fee returned and net amount',
    optional: true,
    properties: {
      gross_amount: money('Gross refunded amount'),
      paypal_fee: money('PayPal fee returned'),
      net_amount: money('Net amount debited'),
      total_refunded_amount: money('Total refunded so far for the capture'),
    },
  },
  payer: {
    type: 'object',
    description: 'Merchant who issued the refund',
    optional: true,
    properties: PARTY_PROPERTIES,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

const PURCHASE_UNIT: OutputProperty = {
  type: 'object',
  properties: {
    reference_id: { type: 'string', description: 'Your ID for the purchase unit', optional: true },
    id: { type: 'string', description: 'PayPal ID for the purchase unit', optional: true },
    amount: {
      type: 'object',
      description: 'Total amount with an optional breakdown',
      optional: true,
      properties: {
        ...MONEY_PROPERTIES,
        breakdown: {
          type: 'json',
          description:
            'item_total, shipping, handling, tax_total, insurance, shipping_discount and discount amounts',
          optional: true,
        },
      },
    },
    payee: {
      type: 'object',
      description: 'Merchant paid',
      optional: true,
      properties: PARTY_PROPERTIES,
    },
    description: { type: 'string', description: 'Purchase description', optional: true },
    custom_id: { type: 'string', description: 'Your reconciliation ID', optional: true },
    invoice_id: { type: 'string', description: 'Your invoice number', optional: true },
    soft_descriptor: {
      type: 'string',
      description: 'Text on the payer card statement',
      optional: true,
    },
    items: {
      type: 'array',
      description: 'Line items: name, unit_amount, tax, quantity, description, sku, category',
      optional: true,
      items: { type: 'json' },
    },
    shipping: { type: 'json', description: 'Shipping name, address and options', optional: true },
    payments: {
      type: 'object',
      description: 'Payments made on this purchase unit',
      optional: true,
      properties: {
        authorizations: {
          type: 'array',
          description: 'Authorized payments',
          optional: true,
          items: { type: 'object', properties: PAYPAL_AUTHORIZATION_PROPERTIES },
        },
        captures: {
          type: 'array',
          description: 'Captured payments',
          optional: true,
          items: { type: 'object', properties: PAYPAL_CAPTURE_PROPERTIES },
        },
        refunds: {
          type: 'array',
          description: 'Refunds',
          optional: true,
          items: { type: 'object', properties: PAYPAL_REFUND_PROPERTIES },
        },
      },
    },
  },
}

/** A Checkout order (Orders v2 `order`). */
export const PAYPAL_ORDER_PROPERTIES = {
  id: { type: 'string', description: 'Order ID' },
  status: {
    type: 'string',
    description: 'CREATED, SAVED, APPROVED, VOIDED, COMPLETED or PAYER_ACTION_REQUIRED',
    optional: true,
  },
  intent: { type: 'string', description: 'CAPTURE or AUTHORIZE', optional: true },
  payment_source: {
    type: 'json',
    description: 'How the payer paid, keyed by method, such as paypal or card',
    optional: true,
  },
  purchase_units: {
    type: 'array',
    description: 'Purchase units, with their authorizations, captures and refunds',
    optional: true,
    items: PURCHASE_UNIT,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

const INVOICE_RECIPIENT: OutputProperty = {
  type: 'object',
  properties: {
    billing_info: {
      type: 'object',
      description: 'Who is billed',
      optional: true,
      properties: {
        business_name: { type: 'string', description: 'Business name', optional: true },
        name: {
          type: 'json',
          description: 'Name: given_name, surname, full_name',
          optional: true,
        },
        email_address: { type: 'string', description: 'Email address', optional: true },
        address: { type: 'json', description: 'Postal address', optional: true },
        language: { type: 'string', description: 'Language for emails', optional: true },
      },
    },
    shipping_info: { type: 'json', description: 'Shipping name and address', optional: true },
  },
}

/** An invoice (Invoicing v2 `invoice`). */
export const PAYPAL_INVOICE_PROPERTIES = {
  id: { type: 'string', description: 'Invoice ID' },
  parent_id: { type: 'string', description: 'Group invoice ID', optional: true },
  status: {
    type: 'string',
    description:
      'DRAFT, SENT, SCHEDULED, PAID, MARKED_AS_PAID, CANCELLED, REFUNDED, PARTIALLY_PAID, PARTIALLY_REFUNDED, MARKED_AS_REFUNDED, UNPAID, PAYMENT_PENDING, AUTO_CANCELLED, PAID_EXTERNAL, REFUNDED_EXTERNAL or SHARED',
    optional: true,
  },
  detail: {
    type: 'object',
    description: 'Invoice number, dates, terms and audit times',
    optional: true,
    properties: {
      invoice_number: { type: 'string', description: 'Invoice number', optional: true },
      reference: { type: 'string', description: 'Reference, such as a PO number', optional: true },
      invoice_date: { type: 'string', description: 'Invoice date (YYYY-MM-DD)', optional: true },
      currency_code: { type: 'string', description: 'Invoice currency' },
      note: { type: 'string', description: 'Note to the recipient', optional: true },
      terms_and_conditions: {
        type: 'string',
        description: 'Terms and conditions',
        optional: true,
      },
      memo: { type: 'string', description: 'Private bookkeeping memo', optional: true },
      payment_term: {
        type: 'object',
        description: 'When payment is due',
        optional: true,
        properties: {
          term_type: {
            type: 'string',
            description:
              'DUE_ON_RECEIPT, DUE_ON_DATE_SPECIFIED, NET_10, NET_15, NET_30, NET_45, NET_60, NET_90 or NO_DUE_DATE',
            optional: true,
          },
          due_date: { type: 'string', description: 'Due date (YYYY-MM-DD)', optional: true },
        },
      },
      metadata: {
        type: 'object',
        description: 'Audit times and the payer and merchant view links',
        optional: true,
        properties: {
          create_time: { type: 'string', description: 'When it was created', optional: true },
          created_by: { type: 'string', description: 'Who created it', optional: true },
          last_update_time: {
            type: 'string',
            description: 'When it was last updated',
            optional: true,
          },
          first_sent_time: {
            type: 'string',
            description: 'When it was first sent',
            optional: true,
          },
          last_sent_time: { type: 'string', description: 'When it was last sent', optional: true },
          cancel_time: { type: 'string', description: 'When it was cancelled', optional: true },
          recipient_view_url: {
            type: 'string',
            description: 'Link where the recipient views and pays the invoice',
            optional: true,
          },
          invoicer_view_url: {
            type: 'string',
            description: 'Link where the merchant views the invoice',
            optional: true,
          },
        },
      },
    },
  },
  invoicer: {
    type: 'json',
    description: 'Merchant details shown on the invoice: business_name, name, email_address',
    optional: true,
  },
  primary_recipients: {
    type: 'array',
    description: 'Recipients billed',
    optional: true,
    items: INVOICE_RECIPIENT,
  },
  additional_recipients: {
    type: 'array',
    description: 'CC email addresses',
    optional: true,
    items: { type: 'string' },
  },
  items: {
    type: 'array',
    description: 'Line items: id, name, description, quantity, unit_amount, tax, discount',
    optional: true,
    items: { type: 'json' },
  },
  configuration: {
    type: 'json',
    description: 'Tip, partial payment, tax and template settings',
    optional: true,
  },
  amount: {
    type: 'object',
    description: 'Invoice total with its breakdown',
    optional: true,
    properties: {
      currency_code: { type: 'string', description: 'Currency code', optional: true },
      value: { type: 'string', description: 'Total amount', optional: true },
      breakdown: {
        type: 'json',
        description: 'item_total, discount, tax_total, shipping and custom amounts',
        optional: true,
      },
    },
  },
  due_amount: money('Amount still due'),
  gratuity: money('Tip paid'),
  payments: {
    type: 'object',
    description: 'Payments recorded against the invoice',
    optional: true,
    properties: {
      paid_amount: money('Total paid'),
      transactions: {
        type: 'array',
        description: 'Payments: type, payment_id, payment_date, method, note, amount',
        optional: true,
        items: { type: 'json' },
      },
    },
  },
  refunds: {
    type: 'object',
    description: 'Refunds recorded against the invoice',
    optional: true,
    properties: {
      refund_amount: money('Total refunded'),
      transactions: {
        type: 'array',
        description: 'Refunds: type, refund_id, refund_date, amount, method',
        optional: true,
        items: { type: 'json' },
      },
    },
  },
  links: LINKS,
} as const satisfies Record<string, OutputProperty>

const PAYOUT_SENDER_BATCH_HEADER: OutputProperty = {
  type: 'object',
  description: 'Your batch header',
  optional: true,
  properties: {
    sender_batch_id: { type: 'string', description: 'Your batch ID', optional: true },
    recipient_type: { type: 'string', description: 'EMAIL, PHONE or PAYPAL_ID', optional: true },
    email_subject: {
      type: 'string',
      description: 'Email subject sent to recipients',
      optional: true,
    },
    email_message: {
      type: 'string',
      description: 'Email message sent to recipients',
      optional: true,
    },
  },
}

/** A payout batch header (Payouts v1 `payout_batch_header`). */
export const PAYPAL_PAYOUT_BATCH_HEADER_PROPERTIES = {
  payout_batch_id: { type: 'string', description: 'Payout batch ID' },
  batch_status: {
    type: 'string',
    description: 'DENIED, PENDING, PROCESSING, SUCCESS or CANCELED',
  },
  time_created: { type: 'string', description: 'When processing began', optional: true },
  time_completed: { type: 'string', description: 'When processing finished', optional: true },
  time_closed: { type: 'string', description: 'When the batch was closed', optional: true },
  sender_batch_header: PAYOUT_SENDER_BATCH_HEADER,
  funding_source: { type: 'string', description: 'Funding source: BALANCE', optional: true },
  amount: payoutMoney('Total paid out'),
  fees: payoutMoney('Total fees'),
} as const satisfies Record<string, OutputProperty>

/** One payout item (Payouts v1 `payout_item` and `payout_batch_items`). */
export const PAYPAL_PAYOUT_ITEM_PROPERTIES = {
  payout_item_id: { type: 'string', description: 'Payout item ID' },
  transaction_id: { type: 'string', description: 'PayPal transaction ID', optional: true },
  activity_id: { type: 'string', description: 'Activity ID linking both sides', optional: true },
  transaction_status: {
    type: 'string',
    description:
      'SUCCESS, FAILED, PENDING, UNCLAIMED, RETURNED, ONHOLD, BLOCKED, REFUNDED or REVERSED',
    optional: true,
  },
  payout_item_fee: payoutMoney('Fee for this item'),
  payout_batch_id: { type: 'string', description: 'Payout batch ID' },
  sender_batch_id: { type: 'string', description: 'Your batch ID', optional: true },
  payout_item: {
    type: 'object',
    description: 'What was sent to whom',
    properties: {
      recipient_type: { type: 'string', description: 'EMAIL, PHONE or PAYPAL_ID', optional: true },
      amount: payoutMoney('Amount sent', false),
      note: { type: 'string', description: 'Note to the recipient', optional: true },
      receiver: { type: 'string', description: 'Recipient email, phone or PayPal ID' },
      sender_item_id: { type: 'string', description: 'Your item ID', optional: true },
      recipient_wallet: { type: 'string', description: 'PAYPAL or VENMO', optional: true },
      purpose: { type: 'string', description: 'Purpose of the payment', optional: true },
    },
  },
  currency_conversion: {
    type: 'json',
    description: 'from_amount, to_amount and exchange_rate when currency was converted',
    optional: true,
  },
  time_processed: {
    type: 'string',
    description: 'When the item was last processed',
    optional: true,
  },
  errors: {
    type: 'json',
    description: 'Why the item failed: name, message, debug_id, details',
    optional: true,
  },
  links: LINKS,
} as const satisfies Record<string, OutputProperty>

/** One transaction from Transaction Search (`transaction_detail`). */
export const PAYPAL_TRANSACTION_DETAIL_PROPERTIES = {
  transaction_info: {
    type: 'object',
    description: 'Transaction details',
    optional: true,
    properties: {
      transaction_id: { type: 'string', description: 'Transaction ID', optional: true },
      paypal_account_id: {
        type: 'string',
        description: 'Counterparty PayPal account ID',
        optional: true,
      },
      paypal_reference_id: {
        type: 'string',
        description: 'Related transaction or event ID',
        optional: true,
      },
      paypal_reference_id_type: {
        type: 'string',
        description: 'ODR, TXN, SUB or PAP',
        optional: true,
      },
      transaction_event_code: {
        type: 'string',
        description: 'Five-character event code, such as T0006',
        optional: true,
      },
      transaction_initiation_date: {
        type: 'string',
        description: 'When it started',
        optional: true,
      },
      transaction_updated_date: {
        type: 'string',
        description: 'When it last changed',
        optional: true,
      },
      transaction_amount: money('Gross amount'),
      fee_amount: money('PayPal fee'),
      transaction_status: {
        type: 'string',
        description: 'D denied, P pending, S success, V reversed',
        optional: true,
      },
      transaction_subject: { type: 'string', description: 'Payment subject', optional: true },
      transaction_note: { type: 'string', description: 'Note from the payer', optional: true },
      invoice_id: { type: 'string', description: 'Merchant invoice ID', optional: true },
      custom_field: { type: 'string', description: 'Merchant custom text', optional: true },
      ending_balance: money('Balance after the transaction'),
      available_balance: money('Available balance after the transaction'),
      protection_eligibility: {
        type: 'string',
        description: '01 eligible, 02 not eligible, 03 partially eligible',
        optional: true,
      },
      instrument_type: { type: 'string', description: 'Funding instrument type', optional: true },
      instrument_sub_type: {
        type: 'string',
        description: 'Funding instrument subtype, such as a card brand',
        optional: true,
      },
    },
  },
  payer_info: {
    type: 'json',
    description: 'Payer: account_id, email_address, payer_name, country_code, address',
    optional: true,
  },
  shipping_info: { type: 'json', description: 'Shipping name, method and address', optional: true },
  cart_info: { type: 'json', description: 'Cart item details', optional: true },
  store_info: { type: 'json', description: 'store_id and terminal_id', optional: true },
  auction_info: { type: 'json', description: 'Auction details', optional: true },
  incentive_info: { type: 'json', description: 'Incentives applied', optional: true },
} as const satisfies Record<string, OutputProperty>

/** One currency balance (`balance_detail`). */
export const PAYPAL_BALANCE_PROPERTIES = {
  currency: { type: 'string', description: 'Currency code' },
  primary: { type: 'boolean', description: 'Whether this is the primary currency', optional: true },
  total_balance: money('Total balance', false),
  available_balance: money('Available balance'),
  withheld_balance: money('Withheld balance'),
} as const satisfies Record<string, OutputProperty>

/** A catalog product (Catalog Products v1 `product`). */
export const PAYPAL_PRODUCT_PROPERTIES = {
  id: { type: 'string', description: 'Product ID' },
  name: { type: 'string', description: 'Product name', optional: true },
  description: { type: 'string', description: 'Product description', optional: true },
  type: { type: 'string', description: 'PHYSICAL, DIGITAL or SERVICE', optional: true },
  category: { type: 'string', description: 'Product category', optional: true },
  image_url: { type: 'string', description: 'Image URL', optional: true },
  home_url: { type: 'string', description: 'Home page URL', optional: true },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

const BILLING_CYCLES: OutputProperty = {
  type: 'array',
  description:
    'Trial and regular billing cycles: pricing_scheme, frequency (interval_unit, interval_count), tenure_type, sequence, total_cycles',
  optional: true,
  items: { type: 'json' },
}

/** A billing plan (Subscriptions v1 `plan`). */
export const PAYPAL_PLAN_PROPERTIES = {
  id: { type: 'string', description: 'Plan ID' },
  product_id: { type: 'string', description: 'Catalog product ID', optional: true },
  name: { type: 'string', description: 'Plan name', optional: true },
  status: { type: 'string', description: 'CREATED, INACTIVE or ACTIVE', optional: true },
  description: { type: 'string', description: 'Plan description', optional: true },
  billing_cycles: BILLING_CYCLES,
  payment_preferences: {
    type: 'json',
    description:
      'auto_bill_outstanding, setup_fee, setup_fee_failure_action and payment_failure_threshold',
    optional: true,
  },
  taxes: {
    type: 'json',
    description: 'Tax percentage and whether it is inclusive',
    optional: true,
  },
  quantity_supported: {
    type: 'boolean',
    description: 'Whether subscribers can choose a quantity',
    optional: true,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

/** A subscription (Subscriptions v1 `subscription`). */
export const PAYPAL_SUBSCRIPTION_PROPERTIES = {
  id: { type: 'string', description: 'Subscription ID' },
  status: {
    type: 'string',
    description: 'APPROVAL_PENDING, APPROVED, ACTIVE, SUSPENDED, CANCELLED or EXPIRED',
    optional: true,
  },
  status_change_note: {
    type: 'string',
    description: 'Reason for the last status change',
    optional: true,
  },
  status_update_time: {
    type: 'string',
    description: 'When the status last changed',
    optional: true,
  },
  plan_id: { type: 'string', description: 'Plan ID', optional: true },
  start_time: { type: 'string', description: 'When billing starts', optional: true },
  quantity: { type: 'string', description: 'Quantity subscribed', optional: true },
  shipping_amount: money('Shipping charged'),
  subscriber: {
    type: 'json',
    description: 'Subscriber: email_address, payer_id, name, shipping_address',
    optional: true,
  },
  billing_info: {
    type: 'object',
    description: 'Billing status, filled once the subscription has been active',
    optional: true,
    properties: {
      outstanding_balance: money('Amount owed', false),
      cycle_executions: {
        type: 'array',
        description: 'Cycles run so far per tenure',
        optional: true,
        items: { type: 'json' },
      },
      last_payment: { type: 'json', description: 'Last payment: amount and time', optional: true },
      next_billing_time: {
        type: 'string',
        description: 'When the next bill is due',
        optional: true,
      },
      final_payment_time: {
        type: 'string',
        description: 'When the last bill is due',
        optional: true,
      },
      failed_payments_count: { type: 'number', description: 'Consecutive failed payments' },
      last_failed_payment: {
        type: 'json',
        description: 'Last failed payment, when asked for with fields=last_failed_payment',
        optional: true,
      },
    },
  },
  custom_id: {
    type: 'string',
    description: 'Your reference, such as an invoice ID',
    optional: true,
  },
  plan_overridden: {
    type: 'boolean',
    description: 'Whether the subscription overrides plan settings',
    optional: true,
  },
  plan: {
    type: 'json',
    description: 'Plan details, when asked for with fields=plan',
    optional: true,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

/** One subscription payment (Subscriptions v1 `transaction`). */
export const PAYPAL_SUBSCRIPTION_TRANSACTION_PROPERTIES = {
  id: { type: 'string', description: 'Transaction ID' },
  status: {
    type: 'string',
    description: 'COMPLETED, DECLINED, PARTIALLY_REFUNDED, PENDING, REFUNDED or FAILED',
    optional: true,
  },
  amount_with_breakdown: {
    type: 'json',
    description:
      'gross_amount, total_item_amount, fee_amount, shipping_amount, tax_amount and net_amount',
  },
  payer_name: { type: 'json', description: 'Payer name', optional: true },
  payer_email: { type: 'string', description: 'Payer email', optional: true },
  time: { type: 'string', description: 'When the payment was made' },
} as const satisfies Record<string, OutputProperty>

const DISPUTE_SUMMARY = {
  dispute_id: { type: 'string', description: 'Dispute ID' },
  reason: {
    type: 'string',
    description:
      'Why the buyer disputed, such as MERCHANDISE_OR_SERVICE_NOT_RECEIVED, UNAUTHORISED or DUPLICATE_TRANSACTION',
    optional: true,
  },
  status: {
    type: 'string',
    description:
      'OPEN, WAITING_FOR_BUYER_RESPONSE, WAITING_FOR_SELLER_RESPONSE, UNDER_REVIEW, RESOLVED or OTHER',
    optional: true,
  },
  dispute_amount: money('Disputed amount'),
  dispute_life_cycle_stage: {
    type: 'string',
    description: 'INQUIRY, CHARGEBACK, PRE_ARBITRATION or ARBITRATION',
    optional: true,
  },
  dispute_channel: { type: 'string', description: 'INTERNAL, EXTERNAL or ALERT', optional: true },
  buyer_response_due_date: {
    type: 'string',
    description: 'When the buyer must respond',
    optional: true,
  },
  seller_response_due_date: {
    type: 'string',
    description: 'When you must respond',
    optional: true,
  },
  links: LINKS,
  ...TIMESTAMPS,
} as const satisfies Record<string, OutputProperty>

/** One dispute in a list (`dispute_info`). */
export const PAYPAL_DISPUTE_SUMMARY_PROPERTIES = {
  ...DISPUTE_SUMMARY,
  dispute_state: {
    type: 'string',
    description:
      'Your side of the dispute: OPEN_INQUIRIES, REQUIRED_ACTION, REQUIRED_OTHER_PARTY_ACTION, UNDER_PAYPAL_REVIEW, APPEALABLE or RESOLVED',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** A dispute's full details (`dispute`). */
export const PAYPAL_DISPUTE_PROPERTIES = {
  ...DISPUTE_SUMMARY,
  disputed_transactions: {
    type: 'array',
    description:
      'Disputed transactions: seller_transaction_id, buyer_transaction_id, transaction_status, gross_amount, invoice_number, buyer, seller, items',
    optional: true,
    items: { type: 'json' },
  },
  external_reason_code: {
    type: 'string',
    description: 'Card issuer chargeback reason code',
    optional: true,
  },
  dispute_outcome: {
    type: 'json',
    description: 'outcome_code, outcome_reason and amount_refunded once resolved',
    optional: true,
  },
  messages: {
    type: 'array',
    description: 'Messages: posted_by, time_posted, content',
    optional: true,
    items: { type: 'json' },
  },
  evidences: {
    type: 'array',
    description: 'Evidence: evidence_type, notes, source, date, documents',
    optional: true,
    items: { type: 'json' },
  },
  offer: {
    type: 'json',
    description: 'Offer: buyer_requested_amount, seller_offered_amount, offer_type, history',
    optional: true,
  },
  refund_details: {
    type: 'json',
    description: 'allowed_refund_amount, and transactions for refunds already made',
    optional: true,
  },
  extensions: { type: 'json', description: 'Category-specific dispute details', optional: true },
  adjudications: {
    type: 'array',
    description: 'PayPal decisions: type, adjudication_time, reason',
    optional: true,
    items: { type: 'json' },
  },
  fund_movements: {
    type: 'array',
    description: 'Money moved by the dispute: party, amount, type, reason',
    optional: true,
    items: { type: 'json' },
  },
  supporting_info: {
    type: 'array',
    description: 'Supporting information: notes, source, provided_time, documents',
    optional: true,
    items: { type: 'json' },
  },
  allowed_response_options: {
    type: 'json',
    description: 'Response options open to you: accept_claim, make_offer, acknowledge_return_item',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** A non-blocking warning on a dispute action (`error_details`), such as a document check. */
export const PAYPAL_DISPUTE_WARNING_PROPERTIES = {
  issue: { type: 'string', description: 'Warning code' },
  description: { type: 'string', description: 'What the warning means', optional: true },
  field: { type: 'string', description: 'Field the warning is about', optional: true },
  value: { type: 'string', description: 'Value the warning is about', optional: true },
  location: { type: 'string', description: 'body, path or query', optional: true },
} as const satisfies Record<string, OutputProperty>

/** The page totals a list returns when asked with `total_required`. */
export const PAYPAL_PAGE_TOTALS = {
  totalItems: {
    type: 'number',
    description: 'Total matching items, when total counts were requested',
    nullable: true,
  },
  totalPages: {
    type: 'number',
    description: 'Total pages, when total counts were requested',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>
