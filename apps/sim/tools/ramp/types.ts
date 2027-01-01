import type { OutputProperty, ToolResponse } from '@/tools/types'

export interface RampAmount {
  currency: string | null
  value: number | null
}

const RAMP_AMOUNT_PROPERTIES = {
  currency: { type: 'string', description: 'Currency', nullable: true },
  value: {
    type: 'number',
    description: 'Amount in the smallest currency denomination; signed for transactions',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampCurrencyAmount {
  amount: number | null
  currency_code: string | null
  minor_unit_conversion_rate: number | null
}

const RAMP_CURRENCY_AMOUNT_PROPERTIES = {
  amount: {
    type: 'number',
    description: 'Amount in the smallest currency denomination',
    nullable: true,
  },
  currency_code: { type: 'string', description: 'Currency code', nullable: true },
  minor_unit_conversion_rate: {
    type: 'number',
    description: 'Divide the amount by this factor to get the major currency value',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampReimbursementAmount {
  currency: string | null
  value: number | null
  minor_unit_conversion_rate: number | null
}

const RAMP_REIMBURSEMENT_AMOUNT_PROPERTIES = {
  currency: { type: 'string', description: 'Currency', nullable: true },
  value: {
    type: 'number',
    description: 'Non-negative amount in the smallest currency denomination',
    nullable: true,
  },
  minor_unit_conversion_rate: {
    type: 'number',
    description: 'Divide the amount by this factor to get the major currency value',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampBillVendor {
  id: string | null
  name: string | null
  remote_code: string | null
  remote_id: string | null
  remote_name: string | null
  type: string | null
}

const RAMP_BILL_VENDOR_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  name: { type: 'string', description: 'Name', nullable: true },
  remote_code: { type: 'string', description: 'Vendor code in the ERP', nullable: true },
  remote_id: { type: 'string', description: 'Remote id', nullable: true },
  remote_name: { type: 'string', description: 'Remote name', nullable: true },
  type: { type: 'string', description: 'Type', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampCardHolder {
  user_id: string | null
  first_name: string | null
  last_name: string | null
  department_id: string | null
  department_name: string | null
  employee_id: string | null
  location_id: string | null
  location_name: string | null
}

const RAMP_CARD_HOLDER_PROPERTIES = {
  user_id: { type: 'string', description: 'User id', nullable: true },
  first_name: { type: 'string', description: 'First name', nullable: true },
  last_name: { type: 'string', description: 'Last name', nullable: true },
  department_id: { type: 'string', description: 'Department id', nullable: true },
  department_name: { type: 'string', description: 'Department name', nullable: true },
  employee_id: { type: 'string', description: 'User-defined employee ID', nullable: true },
  location_id: { type: 'string', description: 'Location id', nullable: true },
  location_name: { type: 'string', description: 'Location name', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampAccountingFieldSelection {
  id: string | null
  name: string | null
  display_name: string | null
  external_id: string | null
  external_code: string | null
  type: string | null
  provider_name: string | null
}

const RAMP_ACCOUNTING_FIELD_SELECTION_PROPERTIES = {
  id: {
    type: 'string',
    description: 'Ramp ID of the selected accounting field option',
    nullable: true,
  },
  name: { type: 'string', description: 'Option name from the ERP', nullable: true },
  display_name: { type: 'string', description: 'Option name set in Ramp', nullable: true },
  external_id: { type: 'string', description: 'Option ID in the ERP', nullable: true },
  external_code: { type: 'string', description: 'Option code in the ERP', nullable: true },
  type: {
    type: 'string',
    description: 'Accounting field type, such as GL_ACCOUNT',
    nullable: true,
  },
  provider_name: { type: 'string', description: 'Accounting field provider name', nullable: true },
} as const satisfies Record<string, OutputProperty>

const RAMP_ACCOUNTING_FIELD_SELECTIONS_OUTPUT = {
  type: 'array',
  description: 'Accounting field options selected to code this record',
  items: { type: 'object', properties: RAMP_ACCOUNTING_FIELD_SELECTION_PROPERTIES },
} as const satisfies OutputProperty

export interface RampMerchantLocation {
  city: string | null
  country: string | null
  postal_code: string | null
  state: string | null
}

const RAMP_MERCHANT_LOCATION_PROPERTIES = {
  city: { type: 'string', description: 'City', nullable: true },
  country: { type: 'string', description: 'Country', nullable: true },
  postal_code: { type: 'string', description: 'Postal code', nullable: true },
  state: { type: 'string', description: 'State', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampDeclineDetails {
  reason: string | null
  declined_amount: RampAmount | null
}

const RAMP_DECLINE_DETAILS_PROPERTIES = {
  reason: { type: 'string', description: 'Decline reason code', nullable: true },
  declined_amount: {
    type: 'json',
    description: 'Declined amount in the settlement currency',
    properties: RAMP_AMOUNT_PROPERTIES,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampBillOwner {
  id: string | null
  first_name: string | null
  last_name: string | null
}

const RAMP_BILL_OWNER_PROPERTIES = {
  id: { type: 'string', description: 'Bill owner user id', nullable: true },
  first_name: { type: 'string', description: 'First name', nullable: true },
  last_name: { type: 'string', description: 'Last name', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampBillPayment {
  id: string | null
  amount: RampCurrencyAmount | null
  payment_method: string | null
  payment_date: string | null
  effective_date: string | null
  customer_friendly_payment_id: string | null
}

const RAMP_BILL_PAYMENT_PROPERTIES = {
  id: { type: 'string', description: 'Payment id, shared by bills paid together', nullable: true },
  amount: {
    type: 'json',
    description: 'Paid amount',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  payment_method: {
    type: 'string',
    description: 'Payment method, such as ACH or CARD',
    nullable: true,
  },
  payment_date: { type: 'string', description: 'Scheduled payment date', nullable: true },
  effective_date: {
    type: 'string',
    description: 'Date a non-card payment is actually initiated',
    nullable: true,
  },
  customer_friendly_payment_id: {
    type: 'string',
    description: 'Customer-friendly payment id for non-card payments',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampVendorAddress {
  address_line_1: string | null
  address_line_2: string | null
  city: string | null
  state: string | null
  postal_code: string | null
  country: string | null
}

const RAMP_VENDOR_ADDRESS_PROPERTIES = {
  address_line_1: { type: 'string', description: 'Address line 1', nullable: true },
  address_line_2: { type: 'string', description: 'Address line 2', nullable: true },
  city: { type: 'string', description: 'City', nullable: true },
  state: { type: 'string', description: 'State or province', nullable: true },
  postal_code: { type: 'string', description: 'Postal code', nullable: true },
  country: { type: 'string', description: 'Country', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampBusiness {
  id: string | null
  business_name_legal: string | null
  business_name_on_card: string | null
  active: boolean | null
  created_time: string | null
  website: string | null
  is_reimbursements_enabled: boolean | null
  initial_approved_limit_amount: RampAmount | null
  enforce_sso: boolean | null
  limit_locked: boolean | null
  is_integrated_with_slack: boolean | null
  phone: string | null
}

export const RAMP_BUSINESS_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  business_name_legal: { type: 'string', description: 'Business name legal', nullable: true },
  business_name_on_card: { type: 'string', description: 'Business name on card', nullable: true },
  active: { type: 'boolean', description: 'Active', nullable: true },
  created_time: { type: 'string', description: 'Created time', nullable: true },
  website: { type: 'string', description: 'Website', nullable: true },
  is_reimbursements_enabled: {
    type: 'boolean',
    description: 'Is reimbursements enabled',
    nullable: true,
  },
  initial_approved_limit_amount: {
    type: 'json',
    description: 'Initial approved limit amount',
    properties: RAMP_AMOUNT_PROPERTIES,
    nullable: true,
  },
  enforce_sso: {
    type: 'boolean',
    description: 'Whether single sign-on is enforced',
    nullable: true,
  },
  limit_locked: {
    type: 'boolean',
    description: 'Whether the credit limit is locked',
    nullable: true,
  },
  is_integrated_with_slack: {
    type: 'boolean',
    description: 'Whether the business has connected Slack',
    nullable: true,
  },
  phone: { type: 'string', description: 'Primary business phone number', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampBalance {
  card_limit_amount: RampCurrencyAmount | null
  available_card_limit_amount: RampCurrencyAmount | null
  card_balance_including_pending_amount: RampCurrencyAmount | null
  card_balance_excluding_pending_amount: RampCurrencyAmount | null
  statement_balance_amount: RampCurrencyAmount | null
  next_billing_date: string | null
  prev_billing_date: string | null
  available_flex_limit_amount: RampCurrencyAmount | null
  balance_including_pending_amount: RampCurrencyAmount | null
  flex_balance_amount: RampCurrencyAmount | null
  flex_limit_amount: RampCurrencyAmount | null
  float_balance_excluding_pending_amount: RampCurrencyAmount | null
  global_limit_amount: RampCurrencyAmount | null
  max_balance_amount: RampCurrencyAmount | null
}

export const RAMP_BALANCE_PROPERTIES = {
  card_limit_amount: {
    type: 'json',
    description: 'Card limit amount',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  available_card_limit_amount: {
    type: 'json',
    description: 'Available card limit amount',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  card_balance_including_pending_amount: {
    type: 'json',
    description: 'Card balance including pending amount',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  card_balance_excluding_pending_amount: {
    type: 'json',
    description: 'Card balance excluding pending amount',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  statement_balance_amount: {
    type: 'json',
    description: 'Statement balance amount',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  next_billing_date: { type: 'string', description: 'Next billing date', nullable: true },
  prev_billing_date: { type: 'string', description: 'Prev billing date', nullable: true },
  available_flex_limit_amount: {
    type: 'json',
    description: 'Remaining available flex spending limit',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  balance_including_pending_amount: {
    type: 'json',
    description: 'Total balance including pending transactions',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  flex_balance_amount: {
    type: 'json',
    description: 'Current flex spending balance',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  flex_limit_amount: {
    type: 'json',
    description: 'Maximum flex spending limit',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  float_balance_excluding_pending_amount: {
    type: 'json',
    description: 'Float account balance excluding pending transactions',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  global_limit_amount: {
    type: 'json',
    description: 'Overall spending limit for the business',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  max_balance_amount: {
    type: 'json',
    description: 'Maximum balance allowed for the business',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampUser {
  id: string | null
  first_name: string | null
  last_name: string | null
  email: string | null
  role: string | null
  status: string | null
  employee_id: string | null
  department_id: string | null
  location_id: string | null
  manager_id: string | null
  entity_id: string | null
  is_manager: boolean | null
  business_id: string | null
  phone: string | null
  scheduled_deactivation_date: string | null
  scheduled_invitation_date: string | null
  custom_fields: RampUserCustomField[]
  managed_by_integration: RampUserIntegration | null
}

export interface RampUserCustomField {
  name: string | null
  value: string | null
}

export interface RampUserIntegration {
  integration_name: string | null
  integration_type: string | null
  last_synced_at: string | null
  managed_field_sources: string[]
}

export const RAMP_USER_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  first_name: { type: 'string', description: 'First name', nullable: true },
  last_name: { type: 'string', description: 'Last name', nullable: true },
  email: { type: 'string', description: 'Email', nullable: true },
  role: { type: 'string', description: 'Role', nullable: true },
  status: { type: 'string', description: 'Status', nullable: true },
  employee_id: { type: 'string', description: 'Employee id', nullable: true },
  department_id: { type: 'string', description: 'Department id', nullable: true },
  location_id: { type: 'string', description: 'Location id', nullable: true },
  manager_id: { type: 'string', description: 'Manager id', nullable: true },
  entity_id: { type: 'string', description: 'Entity id', nullable: true },
  is_manager: { type: 'boolean', description: 'Is manager', nullable: true },
  business_id: { type: 'string', description: 'Business id', nullable: true },
  phone: { type: 'string', description: 'Phone number', nullable: true },
  scheduled_deactivation_date: {
    type: 'string',
    description: 'Scheduled deactivation date (ISO 8601)',
    nullable: true,
  },
  scheduled_invitation_date: {
    type: 'string',
    description: 'Scheduled invitation date for draft users (ISO 8601)',
    nullable: true,
  },
  custom_fields: {
    type: 'array',
    description: 'Custom fields on the user',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Custom field name', nullable: true },
        value: { type: 'string', description: 'Custom field value', nullable: true },
      },
    },
  },
  managed_by_integration: {
    type: 'json',
    description: 'HRIS or SCIM integration that manages this user, if any',
    properties: {
      integration_name: { type: 'string', description: 'Integration name', nullable: true },
      integration_type: { type: 'string', description: 'HRIS or SCIM', nullable: true },
      last_synced_at: { type: 'string', description: 'Last sync time (ISO 8601)', nullable: true },
      managed_field_sources: {
        type: 'array',
        description: 'User fields managed by the integration',
        items: { type: 'string' },
      },
    },
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampTransaction {
  id: string | null
  entity_amount: RampAmount | null
  merchant_amount: RampAmount | null
  merchant_name: string | null
  merchant_descriptor: string | null
  merchant_category_code: string | null
  memo: string | null
  state: string | null
  card_id: string | null
  card_holder: RampCardHolder | null
  user_transaction_time: string | null
  settlement_date: string | null
  all_requirements_met_and_approved: boolean | null
  sync_status: string | null
  entity_id: string | null
  updated_at: string | null
  accounting_date: string | null
  accounting_field_selections: RampAccountingFieldSelection[]
  card_present: boolean | null
  merchant_id: string | null
  merchant_category_code_description: string | null
  merchant_location: RampMerchantLocation | null
  original_transaction_amount: RampCurrencyAmount | null
  original_transaction_id: string | null
  decline_details: RampDeclineDetails | null
  receipts: string[]
  sk_category_id: number | null
  sk_category_name: string | null
  fund_id: string | null
  spend_program_id: string | null
  statement_id: string | null
  synced_at: string | null
  trip_id: string | null
  trip_name: string | null
}

export const RAMP_TRANSACTION_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  entity_amount: {
    type: 'json',
    description: 'Entity amount',
    properties: RAMP_AMOUNT_PROPERTIES,
    nullable: true,
  },
  merchant_amount: {
    type: 'json',
    description: 'Merchant amount',
    properties: RAMP_AMOUNT_PROPERTIES,
    nullable: true,
  },
  merchant_name: { type: 'string', description: 'Merchant name', nullable: true },
  merchant_descriptor: { type: 'string', description: 'Merchant descriptor', nullable: true },
  merchant_category_code: { type: 'string', description: 'Merchant category code', nullable: true },
  memo: { type: 'string', description: 'Memo', nullable: true },
  state: { type: 'string', description: 'State', nullable: true },
  card_id: { type: 'string', description: 'Card id', nullable: true },
  card_holder: {
    type: 'json',
    description: 'Card holder',
    properties: RAMP_CARD_HOLDER_PROPERTIES,
    nullable: true,
  },
  user_transaction_time: { type: 'string', description: 'User transaction time', nullable: true },
  settlement_date: { type: 'string', description: 'Settlement date', nullable: true },
  all_requirements_met_and_approved: {
    type: 'boolean',
    description: 'All requirements met and approved',
    nullable: true,
  },
  sync_status: { type: 'string', description: 'Sync status', nullable: true },
  entity_id: { type: 'string', description: 'Entity id', nullable: true },
  updated_at: { type: 'string', description: 'Updated at', nullable: true },
  accounting_date: { type: 'string', description: 'Accounting date (ISO 8601)', nullable: true },
  accounting_field_selections: RAMP_ACCOUNTING_FIELD_SELECTIONS_OUTPUT,
  card_present: {
    type: 'boolean',
    description: 'Whether the card was present at the terminal',
    nullable: true,
  },
  merchant_id: { type: 'string', description: 'Merchant id', nullable: true },
  merchant_category_code_description: {
    type: 'string',
    description: 'Merchant category code description',
    nullable: true,
  },
  merchant_location: {
    type: 'json',
    description: 'Merchant location',
    properties: RAMP_MERCHANT_LOCATION_PROPERTIES,
    nullable: true,
  },
  original_transaction_amount: {
    type: 'json',
    description: 'Original amount before currency conversion',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  original_transaction_id: {
    type: 'string',
    description: 'Original transaction id for refunds',
    nullable: true,
  },
  decline_details: {
    type: 'json',
    description: 'Decline details for declined transactions',
    properties: RAMP_DECLINE_DETAILS_PROPERTIES,
    nullable: true,
  },
  receipts: {
    type: 'array',
    description: 'Receipt ids, oldest first',
    items: { type: 'string' },
  },
  sk_category_id: { type: 'number', description: 'Ramp category code', nullable: true },
  sk_category_name: { type: 'string', description: 'Ramp category name', nullable: true },
  fund_id: { type: 'string', description: 'Fund (spend limit) id', nullable: true },
  spend_program_id: { type: 'string', description: 'Spend program id', nullable: true },
  statement_id: { type: 'string', description: 'Statement id', nullable: true },
  synced_at: {
    type: 'string',
    description: 'Time the transaction synced to the ERP (ISO 8601)',
    nullable: true,
  },
  trip_id: { type: 'string', description: 'Trip id', nullable: true },
  trip_name: { type: 'string', description: 'Trip name', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampPhysicalCard {
  id: string | null
  cardholder_id: string | null
  cardholder_name: string | null
  display_name: string | null
  last_four: string | null
  state: string | null
  is_suspended: boolean | null
  fund_id: string | null
  created_at: string | null
  expiration: string | null
  is_physical: boolean | null
  is_primary: boolean | null
  has_program_overridden: boolean | null
  automatic_routing_enabled: boolean | null
  fulfillment: RampCardFulfillment | null
}

export interface RampCardFulfillment {
  fulfillment_status: string | null
  shipping_date: string | null
  shipping_eta: string | null
  shipping_tracking_url: string | null
}

export const RAMP_PHYSICAL_CARD_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  cardholder_id: { type: 'string', description: 'Cardholder id', nullable: true },
  cardholder_name: { type: 'string', description: 'Cardholder name', nullable: true },
  display_name: { type: 'string', description: 'Display name', nullable: true },
  last_four: { type: 'string', description: 'Last four', nullable: true },
  state: { type: 'string', description: 'State', nullable: true },
  is_suspended: { type: 'boolean', description: 'Is suspended', nullable: true },
  fund_id: { type: 'string', description: 'Fund id', nullable: true },
  created_at: { type: 'string', description: 'Created at', nullable: true },
  expiration: { type: 'string', description: 'Expiration date (MMYY)', nullable: true },
  is_physical: { type: 'boolean', description: 'Whether this is a physical card', nullable: true },
  is_primary: {
    type: 'boolean',
    description: 'Whether this is the primary card for the user',
    nullable: true,
  },
  has_program_overridden: {
    type: 'boolean',
    description: 'Whether the card overrides its card program defaults',
    nullable: true,
  },
  automatic_routing_enabled: {
    type: 'boolean',
    description: 'Whether automatic routing is enabled',
    nullable: true,
  },
  fulfillment: {
    type: 'json',
    description: 'Card shipping and fulfillment details',
    properties: {
      fulfillment_status: {
        type: 'string',
        description: 'ORDERED, ISSUED, SHIPPED, DELIVERED, DIGITALLY_PRESENTED, or REJECTED',
        nullable: true,
      },
      shipping_date: { type: 'string', description: 'Ship date (ISO 8601)', nullable: true },
      shipping_eta: { type: 'string', description: 'Estimated arrival (ISO 8601)', nullable: true },
      shipping_tracking_url: { type: 'string', description: 'Tracking URL', nullable: true },
    },
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampVirtualCard {
  id: string | null
  user_id: string | null
  fund_id: string | null
  is_card_suspended: boolean | null
  created_at: string | null
}

export const RAMP_VIRTUAL_CARD_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  user_id: { type: 'string', description: 'User id', nullable: true },
  fund_id: { type: 'string', description: 'Fund id', nullable: true },
  is_card_suspended: { type: 'boolean', description: 'Is card suspended', nullable: true },
  created_at: { type: 'string', description: 'Created at', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampVendor {
  id: string | null
  name: string | null
  name_legal: string | null
  description: string | null
  is_active: boolean | null
  external_vendor_id: string | null
  accounting_vendor_remote_id: string | null
  vendor_owner_id: string | null
  country: string | null
  created_at: string | null
  total_spend_all_time: RampCurrencyAmount | null
  total_spend_last_30_days: RampCurrencyAmount | null
  total_spend_ytd: RampCurrencyAmount | null
  display_name: string | null
  merchant_id: string | null
  parent_vendor_id: string | null
  default_entity_id: string | null
  net_payment_terms: number | null
  billing_frequency: string | null
  vendor_type: string | null
  federal_tax_classification: string | null
  sk_category_id: number | null
  sk_category_name: string | null
  state: string | null
  is_deletable: boolean | null
  updated_at: string | null
  address: RampVendorAddress | null
  contacts: string[]
  total_spend_last_365_days: RampCurrencyAmount | null
  approval_status: string | null
}

export const RAMP_VENDOR_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  name: { type: 'string', description: 'Name', nullable: true },
  name_legal: { type: 'string', description: 'Name legal', nullable: true },
  description: { type: 'string', description: 'Description', nullable: true },
  is_active: { type: 'boolean', description: 'Is active', nullable: true },
  external_vendor_id: { type: 'string', description: 'External vendor id', nullable: true },
  accounting_vendor_remote_id: {
    type: 'string',
    description: 'Accounting vendor remote id',
    nullable: true,
  },
  vendor_owner_id: { type: 'string', description: 'Vendor owner id', nullable: true },
  country: { type: 'string', description: 'Country', nullable: true },
  created_at: { type: 'string', description: 'Created at', nullable: true },
  total_spend_all_time: {
    type: 'json',
    description: 'Total spend all time',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  total_spend_last_30_days: {
    type: 'json',
    description: 'Total spend last 30 days',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  total_spend_ytd: {
    type: 'json',
    description: 'Total spend ytd',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  display_name: { type: 'string', description: 'Display name', nullable: true },
  merchant_id: { type: 'string', description: 'Card merchant id', nullable: true },
  parent_vendor_id: { type: 'string', description: 'Parent vendor id', nullable: true },
  default_entity_id: { type: 'string', description: 'Default business entity id', nullable: true },
  net_payment_terms: {
    type: 'number',
    description: 'Days after receipt that payment is due; 0 means due on receipt',
    nullable: true,
  },
  billing_frequency: {
    type: 'string',
    description: 'Billing frequency, such as MONTHLY or ANNUAL',
    nullable: true,
  },
  vendor_type: { type: 'string', description: 'BUSINESS or INDIVIDUAL', nullable: true },
  federal_tax_classification: {
    type: 'string',
    description: 'Federal tax classification',
    nullable: true,
  },
  sk_category_id: { type: 'number', description: 'Ramp category code', nullable: true },
  sk_category_name: { type: 'string', description: 'Ramp category name', nullable: true },
  state: { type: 'string', description: 'Vendor state', nullable: true },
  is_deletable: {
    type: 'boolean',
    description: 'Whether the vendor can be deleted',
    nullable: true,
  },
  updated_at: { type: 'string', description: 'Last update time (ISO 8601)', nullable: true },
  address: {
    type: 'json',
    description: 'Default vendor address',
    properties: RAMP_VENDOR_ADDRESS_PROPERTIES,
    nullable: true,
  },
  contacts: {
    type: 'array',
    description: 'Vendor contact ids',
    items: { type: 'string' },
  },
  total_spend_last_365_days: {
    type: 'json',
    description: 'Total spend over the last 365 days',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  approval_status: {
    type: 'string',
    description: 'APPROVED, PENDING, or REJECTED (returned by Get Vendor only)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampBill {
  id: string | null
  invoice_number: string | null
  amount: RampCurrencyAmount | null
  vendor: RampBillVendor | null
  memo: string | null
  status: string | null
  status_summary: string | null
  approval_status: string | null
  sync_status: string | null
  due_at: string | null
  issued_at: string | null
  paid_at: string | null
  created_at: string | null
  entity_id: string | null
  accounting_date: string | null
  accounting_field_selections: RampAccountingFieldSelection[]
  archived_at: string | null
  bill_owner: RampBillOwner | null
  deep_link_url: string | null
  draft_bill_id: string | null
  enable_accounting_sync: boolean | null
  invoice_urls: string[]
  is_payment_sync_ready: boolean | null
  payment: RampBillPayment | null
  posting_date: string | null
  purchase_order_id: string | null
  remote_id: string | null
  vendor_contact_id: string | null
  vendor_memo: string | null
}

export const RAMP_BILL_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  invoice_number: { type: 'string', description: 'Invoice number', nullable: true },
  amount: {
    type: 'json',
    description: 'Amount in the smallest currency denomination',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  vendor: {
    type: 'json',
    description: 'Vendor',
    properties: RAMP_BILL_VENDOR_PROPERTIES,
    nullable: true,
  },
  memo: { type: 'string', description: 'Memo', nullable: true },
  status: { type: 'string', description: 'Status', nullable: true },
  status_summary: { type: 'string', description: 'Status summary', nullable: true },
  approval_status: { type: 'string', description: 'Approval status', nullable: true },
  sync_status: { type: 'string', description: 'Sync status', nullable: true },
  due_at: { type: 'string', description: 'Due at', nullable: true },
  issued_at: { type: 'string', description: 'Issued at', nullable: true },
  paid_at: { type: 'string', description: 'Paid at', nullable: true },
  created_at: { type: 'string', description: 'Created at', nullable: true },
  entity_id: { type: 'string', description: 'Entity id', nullable: true },
  accounting_date: { type: 'string', description: 'Accounting date', nullable: true },
  accounting_field_selections: RAMP_ACCOUNTING_FIELD_SELECTIONS_OUTPUT,
  archived_at: { type: 'string', description: 'Time the bill was archived', nullable: true },
  bill_owner: {
    type: 'json',
    description: 'Bill owner',
    properties: RAMP_BILL_OWNER_PROPERTIES,
    nullable: true,
  },
  deep_link_url: { type: 'string', description: 'Link to the bill in the ERP', nullable: true },
  draft_bill_id: {
    type: 'string',
    description: 'Draft bill this bill was created from',
    nullable: true,
  },
  enable_accounting_sync: {
    type: 'boolean',
    description: 'Whether the bill syncs to the ERP',
    nullable: true,
  },
  invoice_urls: {
    type: 'array',
    description: 'Pre-signed URLs for the bill attachments',
    items: { type: 'string' },
  },
  is_payment_sync_ready: {
    type: 'boolean',
    description: 'Whether the payment is ready for accounting export',
    nullable: true,
  },
  payment: {
    type: 'json',
    description: 'First payment on the bill',
    properties: RAMP_BILL_PAYMENT_PROPERTIES,
    nullable: true,
  },
  posting_date: {
    type: 'string',
    description: 'Date the bill was posted to the ERP',
    nullable: true,
  },
  purchase_order_id: { type: 'string', description: 'Matched purchase order id', nullable: true },
  remote_id: { type: 'string', description: 'External bill id', nullable: true },
  vendor_contact_id: { type: 'string', description: 'Vendor contact id', nullable: true },
  vendor_memo: { type: 'string', description: 'Memo to the vendor', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampReimbursement {
  id: string | null
  user_id: string | null
  user_email: string | null
  user_full_name: string | null
  entity_amount: RampReimbursementAmount | null
  merchant_amount: RampReimbursementAmount | null
  merchant: string | null
  memo: string | null
  state: string | null
  direction: string | null
  type: string | null
  transaction_date: string | null
  created_at: string | null
  submitted_at: string | null
  approved_at: string | null
  payment_processed_at: string | null
  sync_status: string | null
  entity_id: string | null
  accounting_date: string | null
  accounting_field_selections: RampAccountingFieldSelection[]
  employee_id: string | null
  merchant_id: string | null
  payee_amount: RampCurrencyAmount | null
  receipts: string[]
  fund_id: string | null
  trip_id: string | null
  synced_at: string | null
  updated_at: string | null
  funding_source: string | null
  payment_id: string | null
  payment_batch_id: string | null
  distance: number | null
  start_location: string | null
  end_location: string | null
}

export const RAMP_REIMBURSEMENT_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  user_id: { type: 'string', description: 'User id', nullable: true },
  user_email: { type: 'string', description: 'User email', nullable: true },
  user_full_name: { type: 'string', description: 'User full name', nullable: true },
  entity_amount: {
    type: 'json',
    description: 'Entity amount',
    properties: RAMP_REIMBURSEMENT_AMOUNT_PROPERTIES,
    nullable: true,
  },
  merchant_amount: {
    type: 'json',
    description: 'Merchant amount',
    properties: RAMP_REIMBURSEMENT_AMOUNT_PROPERTIES,
    nullable: true,
  },
  merchant: { type: 'string', description: 'Merchant', nullable: true },
  memo: { type: 'string', description: 'Memo', nullable: true },
  state: { type: 'string', description: 'State', nullable: true },
  direction: { type: 'string', description: 'Direction', nullable: true },
  type: { type: 'string', description: 'Type', nullable: true },
  transaction_date: { type: 'string', description: 'Transaction date', nullable: true },
  created_at: { type: 'string', description: 'Created at', nullable: true },
  submitted_at: { type: 'string', description: 'Submitted at', nullable: true },
  approved_at: { type: 'string', description: 'Approved at', nullable: true },
  payment_processed_at: { type: 'string', description: 'Payment processed at', nullable: true },
  sync_status: { type: 'string', description: 'Sync status', nullable: true },
  entity_id: { type: 'string', description: 'Entity id', nullable: true },
  accounting_date: { type: 'string', description: 'Accounting date', nullable: true },
  accounting_field_selections: RAMP_ACCOUNTING_FIELD_SELECTIONS_OUTPUT,
  employee_id: { type: 'string', description: 'Employee id of the submitter', nullable: true },
  merchant_id: { type: 'string', description: 'Merchant id', nullable: true },
  payee_amount: {
    type: 'json',
    description: 'Amount and currency received by the payee',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  receipts: {
    type: 'array',
    description: 'Receipt ids',
    items: { type: 'string' },
  },
  fund_id: {
    type: 'string',
    description: 'Fund the reimbursement is attributed to',
    nullable: true,
  },
  trip_id: { type: 'string', description: 'Trip id', nullable: true },
  synced_at: {
    type: 'string',
    description: 'Time the reimbursement synced to the ERP',
    nullable: true,
  },
  updated_at: { type: 'string', description: 'Last update time (ISO 8601)', nullable: true },
  funding_source: {
    type: 'string',
    description: 'RAMP_FUNDED, NOT_RAMP_FUNDED, PAID_OUTSIDE_RAMP, or PENDING',
    nullable: true,
  },
  payment_id: { type: 'string', description: 'Payment id once paid', nullable: true },
  payment_batch_id: { type: 'string', description: 'Payment batch id', nullable: true },
  distance: {
    type: 'number',
    description: 'Distance in miles for mileage reimbursements',
    nullable: true,
  },
  start_location: {
    type: 'string',
    description: 'Trip start for mileage reimbursements',
    nullable: true,
  },
  end_location: {
    type: 'string',
    description: 'Trip end for mileage reimbursements',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampDraftBill {
  id: string | null
  invoice_number: string | null
  amount: RampCurrencyAmount | null
  vendor: RampBillVendor | null
  bill_owner: RampBillOwner | null
  memo: string | null
  vendor_memo: string | null
  payment_method: string | null
  status: string | null
  sync_status: string | null
  due_at: string | null
  issued_at: string | null
  accounting_date: string | null
  posting_date: string | null
  created_at: string | null
  entity_id: string | null
  remote_id: string | null
  invoice_urls: string[]
  accounting_field_selections: RampAccountingFieldSelection[]
}

export const RAMP_DRAFT_BILL_PROPERTIES = {
  id: { type: 'string', description: 'Draft bill id', nullable: true },
  invoice_number: { type: 'string', description: 'Invoice number', nullable: true },
  amount: {
    type: 'json',
    description: 'Amount in the smallest currency denomination',
    properties: RAMP_CURRENCY_AMOUNT_PROPERTIES,
    nullable: true,
  },
  vendor: {
    type: 'json',
    description: 'Vendor',
    properties: RAMP_BILL_VENDOR_PROPERTIES,
    nullable: true,
  },
  bill_owner: {
    type: 'json',
    description: 'Bill owner',
    properties: RAMP_BILL_OWNER_PROPERTIES,
    nullable: true,
  },
  memo: { type: 'string', description: 'Memo', nullable: true },
  vendor_memo: { type: 'string', description: 'Memo to the vendor', nullable: true },
  payment_method: { type: 'string', description: 'Payment method', nullable: true },
  status: { type: 'string', description: 'Always DRAFT', nullable: true },
  sync_status: { type: 'string', description: 'Always NOT_SYNCED', nullable: true },
  due_at: { type: 'string', description: 'Due date', nullable: true },
  issued_at: { type: 'string', description: 'Invoice issue date', nullable: true },
  accounting_date: { type: 'string', description: 'Accounting date', nullable: true },
  posting_date: { type: 'string', description: 'ERP posting date', nullable: true },
  created_at: { type: 'string', description: 'Created at', nullable: true },
  entity_id: { type: 'string', description: 'Entity id', nullable: true },
  remote_id: { type: 'string', description: 'External bill id', nullable: true },
  invoice_urls: {
    type: 'array',
    description: 'Pre-signed URLs to download invoice files',
    items: { type: 'string' },
  },
  accounting_field_selections: RAMP_ACCOUNTING_FIELD_SELECTIONS_OUTPUT,
} as const satisfies Record<string, OutputProperty>

export interface RampVendorContact {
  id: string | null
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  is_default: boolean | null
}

export const RAMP_VENDOR_CONTACT_PROPERTIES = {
  id: { type: 'string', description: 'Vendor contact id', nullable: true },
  first_name: { type: 'string', description: 'First name', nullable: true },
  last_name: { type: 'string', description: 'Last name', nullable: true },
  email: { type: 'string', description: 'Email', nullable: true },
  phone: { type: 'string', description: 'Phone', nullable: true },
  is_default: {
    type: 'boolean',
    description: 'Whether this is the default contact',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface RampMemo {
  id: string | null
  memo: string | null
}

export const RAMP_MEMO_PROPERTIES = {
  id: { type: 'string', description: 'Id', nullable: true },
  memo: { type: 'string', description: 'Memo', nullable: true },
} as const satisfies Record<string, OutputProperty>

export interface RampGetBusinessParams {
  accessToken: string
}

export interface RampGetBusinessResponse extends ToolResponse {
  output: {
    business: RampBusiness
  }
}

export interface RampGetBalanceParams {
  accessToken: string
}

export interface RampGetBalanceResponse extends ToolResponse {
  output: {
    balance: RampBalance
  }
}

export interface RampListUsersParams {
  accessToken: string
  email?: string
  status?: string
  department_id?: string
  entity_id?: string
  employee_id?: string
  role?: string
  location_id?: string
  start?: string
  page_size?: number
}

export interface RampListUsersResponse extends ToolResponse {
  output: {
    users: RampUser[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetUserParams {
  accessToken: string
  user_id: string
}

export interface RampGetUserResponse extends ToolResponse {
  output: {
    user: RampUser
  }
}

export interface RampListTransactionsParams {
  accessToken: string
  user_id?: string
  department_id?: string
  from_date?: string
  to_date?: string
  transaction_state?: string
  sync_status?: string
  entity_id?: string
  location_id?: string
  merchant_id?: string
  card_id?: string
  spend_program_id?: string
  statement_id?: string
  trip_id?: string
  transaction_approval_status?: string
  awaiting_approval_by_user_id?: string
  has_been_approved?: boolean
  all_requirements_met_and_approved?: boolean
  requires_memo?: boolean
  has_no_sync_commits?: boolean
  synced_after?: string
  min_amount?: number
  max_amount?: number
  order_by?: string
  include_count?: boolean
  start?: string
  page_size?: number
}

export interface RampListTransactionsResponse extends ToolResponse {
  output: {
    transactions: RampTransaction[]
    nextCursor: string | null
    nextPageUrl: string | null
    totalCount: number | null
  }
}

export interface RampGetTransactionParams {
  accessToken: string
  transaction_id: string
}

export interface RampGetTransactionResponse extends ToolResponse {
  output: {
    transaction: RampTransaction
  }
}

export interface RampListPhysicalCardsParams {
  accessToken: string
  user_id?: string
  display_name?: string
  include_activated_only?: boolean
  include_terminated_only?: boolean
  start?: string
  page_size?: number
}

export interface RampListPhysicalCardsResponse extends ToolResponse {
  output: {
    physicalCards: RampPhysicalCard[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetPhysicalCardParams {
  accessToken: string
  card_id: string
}

export interface RampGetPhysicalCardResponse extends ToolResponse {
  output: {
    physicalCard: RampPhysicalCard
  }
}

export interface RampListVirtualCardsParams {
  accessToken: string
  user_id?: string
  entity_id?: string
  is_terminated?: boolean
  start?: string
  page_size?: number
}

export interface RampListVirtualCardsResponse extends ToolResponse {
  output: {
    virtualCards: RampVirtualCard[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetVirtualCardParams {
  accessToken: string
  card_id: string
}

export interface RampGetVirtualCardResponse extends ToolResponse {
  output: {
    virtualCard: RampVirtualCard
  }
}

export interface RampListVendorsParams {
  accessToken: string
  name?: string
  external_vendor_id?: string
  vendor_owner_id?: string
  merchant_id?: string
  is_active?: boolean
  from_created_at?: string
  to_created_at?: string
  from_updated_at?: string
  to_updated_at?: string
  start?: string
  page_size?: number
}

export interface RampListVendorsResponse extends ToolResponse {
  output: {
    vendors: RampVendor[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetVendorParams {
  accessToken: string
  vendor_id: string
}

export interface RampGetVendorResponse extends ToolResponse {
  output: {
    vendor: RampVendor
  }
}

export interface RampListBillsParams {
  accessToken: string
  vendor_id?: string
  payment_status?: string
  approval_status?: string
  from_due_date?: string
  to_due_date?: string
  entity_id?: string
  invoice_number?: string
  remote_id?: string
  bill_sync_status?: string
  sync_ready?: boolean
  is_archived?: boolean
  from_created_at?: string
  to_created_at?: string
  from_issued_date?: string
  to_issued_date?: string
  from_paid_at?: string
  to_paid_at?: string
  min_amount?: number
  max_amount?: number
  start?: string
  page_size?: number
}

export interface RampListBillsResponse extends ToolResponse {
  output: {
    bills: RampBill[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetBillParams {
  accessToken: string
  bill_id: string
}

export interface RampGetBillResponse extends ToolResponse {
  output: {
    bill: RampBill
  }
}

export interface RampListReimbursementsParams {
  accessToken: string
  user_id?: string
  reimbursement_state?: string
  from_date?: string
  to_date?: string
  sync_status?: string
  direction?: string
  entity_id?: string
  trip_id?: string
  awaiting_approval_by_user_id?: string
  has_been_approved?: boolean
  is_draft?: boolean
  from_transaction_date?: string
  to_transaction_date?: string
  from_submitted_at?: string
  to_submitted_at?: string
  updated_after?: string
  synced_after?: string
  start?: string
  page_size?: number
}

export interface RampListReimbursementsResponse extends ToolResponse {
  output: {
    reimbursements: RampReimbursement[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetReimbursementParams {
  accessToken: string
  reimbursement_id: string
}

export interface RampGetReimbursementResponse extends ToolResponse {
  output: {
    reimbursement: RampReimbursement
  }
}

export interface RampGetMemoParams {
  accessToken: string
  transaction_id: string
}

export interface RampGetMemoResponse extends ToolResponse {
  output: {
    memo: RampMemo
  }
}

export interface RampCreateMemoParams {
  accessToken: string
  transaction_id: string
  memo: string
  is_memo_recurring?: boolean
}

export interface RampCreateMemoResponse extends ToolResponse {
  output: {
    memo: RampMemo
  }
}

export interface RampListMemosParams {
  accessToken: string
  user_id?: string
  card_id?: string
  department_id?: string
  location_id?: string
  manager_id?: string
  merchant_id?: string
  from_date?: string
  to_date?: string
  start?: string
  page_size?: number
}

export interface RampListMemosResponse extends ToolResponse {
  output: {
    memos: RampMemo[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampListDraftBillsParams {
  accessToken: string
  vendor_id?: string
  entity_id?: string
  invoice_number?: string
  remote_id?: string
  from_created_at?: string
  to_created_at?: string
  from_due_date?: string
  to_due_date?: string
  from_issued_date?: string
  to_issued_date?: string
  start?: string
  page_size?: number
}

export interface RampListDraftBillsResponse extends ToolResponse {
  output: {
    draftBills: RampDraftBill[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}

export interface RampGetDraftBillParams {
  accessToken: string
  draft_bill_id: string
}

export interface RampGetDraftBillResponse extends ToolResponse {
  output: {
    draftBill: RampDraftBill
  }
}

export interface RampListVendorContactsParams {
  accessToken: string
  vendor_id: string
  start?: string
  page_size?: number
}

export interface RampListVendorContactsResponse extends ToolResponse {
  output: {
    vendorContacts: RampVendorContact[]
    nextCursor: string | null
    nextPageUrl: string | null
  }
}
