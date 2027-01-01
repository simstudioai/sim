import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import type {
  RampAccountingFieldSelection,
  RampAmount,
  RampBalance,
  RampBill,
  RampBillOwner,
  RampBillVendor,
  RampBusiness,
  RampCardHolder,
  RampCurrencyAmount,
  RampDraftBill,
  RampMemo,
  RampPhysicalCard,
  RampReimbursement,
  RampReimbursementAmount,
  RampTransaction,
  RampUser,
  RampVendor,
  RampVendorContact,
  RampVirtualCard,
} from '@/tools/ramp/types'

export function buildRampHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
}

export function appendRampPagination(
  query: URLSearchParams,
  params: { start?: string; page_size?: number }
): void {
  const pageSize = params.page_size ?? 20
  if (!Number.isInteger(pageSize) || pageSize < 2 || pageSize > 100) {
    throw new Error('Ramp page size must be an integer between 2 and 100')
  }
  query.set('page_size', String(pageSize))
  if (params.start?.trim()) query.set('start', params.start.trim())
}

/** Sets each provided filter on the query; empty strings, null, and undefined are skipped. */
export function appendRampQuery(
  query: URLSearchParams,
  filters: Record<string, string | number | boolean | null | undefined>
): void {
  for (const [key, value] of Object.entries(filters)) {
    if (value == null) continue
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) query.set(key, trimmed)
      continue
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error(`Ramp filter ${key} must be a finite number`)
    }
    query.set(key, String(value))
  }
}

export async function parseRampResponse(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  let payload: unknown = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = null
  }
  if (!response.ok || (isRecordLike(payload) && payload.error_v2)) {
    const error = toRecord(isRecordLike(payload) ? payload.error_v2 : undefined)
    const message = toStringOrNull(error.message) ?? (response.statusText || 'Request failed')
    const code = toStringOrNull(error.error_code)
    throw new Error(`Ramp API error (${response.status})${code ? ` ${code}` : ''}: ${message}`)
  }
  if (!isRecordLike(payload)) throw new Error('Ramp returned an invalid response')
  return payload
}

export function getRampPagination(data: Record<string, unknown>): {
  nextCursor: string | null
  nextPageUrl: string | null
} {
  const page = toRecord(data.page)
  const nextPageUrl = toStringOrNull(page.next)
  return {
    nextPageUrl,
    nextCursor: nextPageUrl ? new URL(nextPageUrl).searchParams.get('start') : null,
  }
}

/** Reads `page.total_count`, which Ramp returns only when `include_count` is set. */
export function getRampTotalCount(data: Record<string, unknown>): number | null {
  return toNumberOrNull(toRecord(data.page).total_count)
}

function projectStringArray(value: unknown): string[] {
  return toArray(value).flatMap((item) => (typeof item === 'string' ? [item] : []))
}

function projectAccountingFieldSelections(value: unknown): RampAccountingFieldSelection[] {
  return toArray(value).map((item) => {
    const data = toRecord(item)
    return {
      id: toStringOrNull(data.id),
      name: toStringOrNull(data.name),
      display_name: toStringOrNull(data.display_name),
      external_id: toStringOrNull(data.external_id),
      external_code: toStringOrNull(data.external_code),
      type: toStringOrNull(data.type),
      provider_name: toStringOrNull(data.provider_name),
    }
  })
}

function projectAmount(value: unknown): RampAmount {
  const data = toRecord(value)
  return {
    currency: toStringOrNull(data.currency),
    value: toNumberOrNull(data.value),
  }
}

function projectCurrencyAmount(value: unknown): RampCurrencyAmount {
  const data = toRecord(value)
  return {
    amount: toNumberOrNull(data.amount),
    currency_code: toStringOrNull(data.currency_code),
    minor_unit_conversion_rate: toNumberOrNull(data.minor_unit_conversion_rate),
  }
}

function projectReimbursementAmount(value: unknown): RampReimbursementAmount {
  const data = toRecord(value)
  return {
    currency: toStringOrNull(data.currency),
    value: toNumberOrNull(data.value),
    minor_unit_conversion_rate: toNumberOrNull(data.minor_unit_conversion_rate),
  }
}

function projectBillVendor(value: unknown): RampBillVendor {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    name: toStringOrNull(data.name),
    remote_code: toStringOrNull(data.remote_code),
    remote_id: toStringOrNull(data.remote_id),
    remote_name: toStringOrNull(data.remote_name),
    type: toStringOrNull(data.type),
  }
}

function projectCardHolder(value: unknown): RampCardHolder {
  const data = toRecord(value)
  return {
    user_id: toStringOrNull(data.user_id),
    first_name: toStringOrNull(data.first_name),
    last_name: toStringOrNull(data.last_name),
    department_id: toStringOrNull(data.department_id),
    department_name: toStringOrNull(data.department_name),
    employee_id: toStringOrNull(data.employee_id),
    location_id: toStringOrNull(data.location_id),
    location_name: toStringOrNull(data.location_name),
  }
}

export function projectBusiness(value: unknown): RampBusiness {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    business_name_legal: toStringOrNull(data.business_name_legal),
    business_name_on_card: toStringOrNull(data.business_name_on_card),
    active: toBooleanOrNull(data.active),
    created_time: toStringOrNull(data.created_time),
    website: toStringOrNull(data.website),
    is_reimbursements_enabled: toBooleanOrNull(data.is_reimbursements_enabled),
    initial_approved_limit_amount:
      data.initial_approved_limit_amount == null
        ? null
        : projectAmount(data.initial_approved_limit_amount),
    enforce_sso: toBooleanOrNull(data.enforce_sso),
    limit_locked: toBooleanOrNull(data.limit_locked),
    is_integrated_with_slack: toBooleanOrNull(data.is_integrated_with_slack),
    phone: toStringOrNull(data.phone),
  }
}

function projectOptionalCurrencyAmount(value: unknown): RampCurrencyAmount | null {
  return value == null ? null : projectCurrencyAmount(value)
}

export function projectBalance(value: unknown): RampBalance {
  const data = toRecord(value)
  return {
    card_limit_amount:
      data.card_limit_amount == null ? null : projectCurrencyAmount(data.card_limit_amount),
    available_card_limit_amount:
      data.available_card_limit_amount == null
        ? null
        : projectCurrencyAmount(data.available_card_limit_amount),
    card_balance_including_pending_amount:
      data.card_balance_including_pending_amount == null
        ? null
        : projectCurrencyAmount(data.card_balance_including_pending_amount),
    card_balance_excluding_pending_amount:
      data.card_balance_excluding_pending_amount == null
        ? null
        : projectCurrencyAmount(data.card_balance_excluding_pending_amount),
    statement_balance_amount:
      data.statement_balance_amount == null
        ? null
        : projectCurrencyAmount(data.statement_balance_amount),
    next_billing_date: toStringOrNull(data.next_billing_date),
    prev_billing_date: toStringOrNull(data.prev_billing_date),
    available_flex_limit_amount: projectOptionalCurrencyAmount(data.available_flex_limit_amount),
    balance_including_pending_amount: projectOptionalCurrencyAmount(
      data.balance_including_pending_amount
    ),
    flex_balance_amount: projectOptionalCurrencyAmount(data.flex_balance_amount),
    flex_limit_amount: projectOptionalCurrencyAmount(data.flex_limit_amount),
    float_balance_excluding_pending_amount: projectOptionalCurrencyAmount(
      data.float_balance_excluding_pending_amount
    ),
    global_limit_amount: projectOptionalCurrencyAmount(data.global_limit_amount),
    max_balance_amount: projectOptionalCurrencyAmount(data.max_balance_amount),
  }
}

export function projectUser(value: unknown): RampUser {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    first_name: toStringOrNull(data.first_name),
    last_name: toStringOrNull(data.last_name),
    email: toStringOrNull(data.email),
    role: toStringOrNull(data.role),
    status: toStringOrNull(data.status),
    employee_id: toStringOrNull(data.employee_id),
    department_id: toStringOrNull(data.department_id),
    location_id: toStringOrNull(data.location_id),
    manager_id: toStringOrNull(data.manager_id),
    entity_id: toStringOrNull(data.entity_id),
    is_manager: toBooleanOrNull(data.is_manager),
    business_id: toStringOrNull(data.business_id),
    phone: toStringOrNull(data.phone),
    scheduled_deactivation_date: toStringOrNull(data.scheduled_deactivation_date),
    scheduled_invitation_date: toStringOrNull(data.scheduled_invitation_date),
    custom_fields: toArray(data.custom_fields).map((item) => {
      const field = toRecord(item)
      return { name: toStringOrNull(field.name), value: toStringOrNull(field.value) }
    }),
    managed_by_integration: isRecordLike(data.managed_by_integration)
      ? {
          integration_name: toStringOrNull(data.managed_by_integration.integration_name),
          integration_type: toStringOrNull(data.managed_by_integration.integration_type),
          last_synced_at: toStringOrNull(data.managed_by_integration.last_synced_at),
          managed_field_sources: projectStringArray(
            data.managed_by_integration.managed_field_sources
          ),
        }
      : null,
  }
}

export function projectTransaction(value: unknown): RampTransaction {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    entity_amount: data.entity_amount == null ? null : projectAmount(data.entity_amount),
    merchant_amount: data.merchant_amount == null ? null : projectAmount(data.merchant_amount),
    merchant_name: toStringOrNull(data.merchant_name),
    merchant_descriptor: toStringOrNull(data.merchant_descriptor),
    merchant_category_code: toStringOrNull(data.merchant_category_code),
    memo: toStringOrNull(data.memo),
    state: toStringOrNull(data.state),
    card_id: toStringOrNull(data.card_id),
    card_holder: data.card_holder == null ? null : projectCardHolder(data.card_holder),
    user_transaction_time: toStringOrNull(data.user_transaction_time),
    settlement_date: toStringOrNull(data.settlement_date),
    all_requirements_met_and_approved: toBooleanOrNull(data.all_requirements_met_and_approved),
    sync_status: toStringOrNull(data.sync_status),
    entity_id: toStringOrNull(data.entity_id),
    updated_at: toStringOrNull(data.updated_at),
    accounting_date: toStringOrNull(data.accounting_date),
    accounting_field_selections: projectAccountingFieldSelections(data.accounting_field_selections),
    card_present: toBooleanOrNull(data.card_present),
    merchant_id: toStringOrNull(data.merchant_id),
    merchant_category_code_description: toStringOrNull(data.merchant_category_code_description),
    merchant_location: isRecordLike(data.merchant_location)
      ? {
          city: toStringOrNull(data.merchant_location.city),
          country: toStringOrNull(data.merchant_location.country),
          postal_code: toStringOrNull(data.merchant_location.postal_code),
          state: toStringOrNull(data.merchant_location.state),
        }
      : null,
    original_transaction_amount: projectOptionalCurrencyAmount(data.original_transaction_amount),
    original_transaction_id: toStringOrNull(data.original_transaction_id),
    decline_details: isRecordLike(data.decline_details)
      ? {
          reason: toStringOrNull(data.decline_details.reason),
          declined_amount:
            data.decline_details.declined_amount == null
              ? null
              : projectAmount(data.decline_details.declined_amount),
        }
      : null,
    receipts: projectStringArray(data.receipts),
    sk_category_id: toNumberOrNull(data.sk_category_id),
    sk_category_name: toStringOrNull(data.sk_category_name),
    fund_id: toStringOrNull(data.fund_id),
    spend_program_id: toStringOrNull(data.spend_program_id),
    statement_id: toStringOrNull(data.statement_id),
    synced_at: toStringOrNull(data.synced_at),
    trip_id: toStringOrNull(data.trip_id),
    trip_name: toStringOrNull(data.trip_name),
  }
}

export function projectPhysicalCard(value: unknown): RampPhysicalCard {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    cardholder_id: toStringOrNull(data.cardholder_id),
    cardholder_name: toStringOrNull(data.cardholder_name),
    display_name: toStringOrNull(data.display_name),
    last_four: toStringOrNull(data.last_four),
    state: toStringOrNull(data.state),
    is_suspended: toBooleanOrNull(data.is_suspended),
    fund_id: toStringOrNull(data.fund_id),
    created_at: toStringOrNull(data.created_at),
    expiration: toStringOrNull(data.expiration),
    is_physical: toBooleanOrNull(data.is_physical),
    is_primary: toBooleanOrNull(data.is_primary),
    has_program_overridden: toBooleanOrNull(data.has_program_overridden),
    automatic_routing_enabled: toBooleanOrNull(data.automatic_routing_enabled),
    fulfillment: isRecordLike(data.fulfillment)
      ? {
          fulfillment_status: toStringOrNull(data.fulfillment.fulfillment_status),
          shipping_date: toStringOrNull(data.fulfillment.shipping_date),
          shipping_eta: toStringOrNull(data.fulfillment.shipping_eta),
          shipping_tracking_url: toStringOrNull(data.fulfillment.shipping_tracking_url),
        }
      : null,
  }
}

export function projectVirtualCard(value: unknown): RampVirtualCard {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    user_id: toStringOrNull(data.user_id),
    fund_id: toStringOrNull(data.fund_id),
    is_card_suspended: toBooleanOrNull(data.is_card_suspended),
    created_at: toStringOrNull(data.created_at),
  }
}

export function projectVendor(value: unknown): RampVendor {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    name: toStringOrNull(data.name),
    name_legal: toStringOrNull(data.name_legal),
    description: toStringOrNull(data.description),
    is_active: toBooleanOrNull(data.is_active),
    external_vendor_id: toStringOrNull(data.external_vendor_id),
    accounting_vendor_remote_id: toStringOrNull(data.accounting_vendor_remote_id),
    vendor_owner_id: toStringOrNull(data.vendor_owner_id),
    country: toStringOrNull(data.country),
    created_at: toStringOrNull(data.created_at),
    total_spend_all_time:
      data.total_spend_all_time == null ? null : projectCurrencyAmount(data.total_spend_all_time),
    total_spend_last_30_days:
      data.total_spend_last_30_days == null
        ? null
        : projectCurrencyAmount(data.total_spend_last_30_days),
    total_spend_ytd:
      data.total_spend_ytd == null ? null : projectCurrencyAmount(data.total_spend_ytd),
    display_name: toStringOrNull(data.display_name),
    merchant_id: toStringOrNull(data.merchant_id),
    parent_vendor_id: toStringOrNull(data.parent_vendor_id),
    default_entity_id: toStringOrNull(data.default_entity_id),
    net_payment_terms: toNumberOrNull(data.net_payment_terms),
    billing_frequency: toStringOrNull(data.billing_frequency),
    vendor_type: toStringOrNull(data.vendor_type),
    federal_tax_classification: toStringOrNull(data.federal_tax_classification),
    sk_category_id: toNumberOrNull(data.sk_category_id),
    sk_category_name: toStringOrNull(data.sk_category_name),
    state: toStringOrNull(data.state),
    is_deletable: toBooleanOrNull(data.is_deletable),
    updated_at: toStringOrNull(data.updated_at),
    address: isRecordLike(data.address)
      ? {
          address_line_1: toStringOrNull(data.address.address_line_1),
          address_line_2: toStringOrNull(data.address.address_line_2),
          city: toStringOrNull(data.address.city),
          state: toStringOrNull(data.address.state),
          postal_code: toStringOrNull(data.address.postal_code),
          country: toStringOrNull(data.address.country),
        }
      : null,
    contacts: projectStringArray(data.contacts),
    total_spend_last_365_days: projectOptionalCurrencyAmount(data.total_spend_last_365_days),
    approval_status: toStringOrNull(data.approval_status),
  }
}

export function projectBill(value: unknown): RampBill {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    invoice_number: toStringOrNull(data.invoice_number),
    amount: data.amount == null ? null : projectCurrencyAmount(data.amount),
    vendor: data.vendor == null ? null : projectBillVendor(data.vendor),
    memo: toStringOrNull(data.memo),
    status: toStringOrNull(data.status),
    status_summary: toStringOrNull(data.status_summary),
    approval_status: toStringOrNull(data.approval_status),
    sync_status: toStringOrNull(data.sync_status),
    due_at: toStringOrNull(data.due_at),
    issued_at: toStringOrNull(data.issued_at),
    paid_at: toStringOrNull(data.paid_at),
    created_at: toStringOrNull(data.created_at),
    entity_id: toStringOrNull(data.entity_id),
    accounting_date: toStringOrNull(data.accounting_date),
    accounting_field_selections: projectAccountingFieldSelections(data.accounting_field_selections),
    archived_at: toStringOrNull(data.archived_at),
    bill_owner: projectBillOwner(data.bill_owner),
    deep_link_url: toStringOrNull(data.deep_link_url),
    draft_bill_id: toStringOrNull(data.draft_bill_id),
    enable_accounting_sync: toBooleanOrNull(data.enable_accounting_sync),
    invoice_urls: projectStringArray(data.invoice_urls),
    is_payment_sync_ready: toBooleanOrNull(data.is_payment_sync_ready),
    payment: isRecordLike(data.payment)
      ? {
          id: toStringOrNull(data.payment.id),
          amount: projectOptionalCurrencyAmount(data.payment.amount),
          payment_method: toStringOrNull(data.payment.payment_method),
          payment_date: toStringOrNull(data.payment.payment_date),
          effective_date: toStringOrNull(data.payment.effective_date),
          customer_friendly_payment_id: toStringOrNull(data.payment.customer_friendly_payment_id),
        }
      : null,
    posting_date: toStringOrNull(data.posting_date),
    purchase_order_id: toStringOrNull(data.purchase_order_id),
    remote_id: toStringOrNull(data.remote_id),
    vendor_contact_id: toStringOrNull(data.vendor_contact_id),
    vendor_memo: toStringOrNull(data.vendor_memo),
  }
}

function projectBillOwner(value: unknown): RampBillOwner | null {
  if (!isRecordLike(value)) return null
  return {
    id: toStringOrNull(value.id),
    first_name: toStringOrNull(value.first_name),
    last_name: toStringOrNull(value.last_name),
  }
}

export function projectDraftBill(value: unknown): RampDraftBill {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    invoice_number: toStringOrNull(data.invoice_number),
    amount: projectOptionalCurrencyAmount(data.amount),
    vendor: data.vendor == null ? null : projectBillVendor(data.vendor),
    bill_owner: projectBillOwner(data.bill_owner),
    memo: toStringOrNull(data.memo),
    vendor_memo: toStringOrNull(data.vendor_memo),
    payment_method: toStringOrNull(data.payment_method),
    status: toStringOrNull(data.status),
    sync_status: toStringOrNull(data.sync_status),
    due_at: toStringOrNull(data.due_at),
    issued_at: toStringOrNull(data.issued_at),
    accounting_date: toStringOrNull(data.accounting_date),
    posting_date: toStringOrNull(data.posting_date),
    created_at: toStringOrNull(data.created_at),
    entity_id: toStringOrNull(data.entity_id),
    remote_id: toStringOrNull(data.remote_id),
    invoice_urls: projectStringArray(data.invoice_urls),
    accounting_field_selections: projectAccountingFieldSelections(data.accounting_field_selections),
  }
}

export function projectVendorContact(value: unknown): RampVendorContact {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    first_name: toStringOrNull(data.first_name),
    last_name: toStringOrNull(data.last_name),
    email: toStringOrNull(data.email),
    phone: toStringOrNull(data.phone),
    is_default: toBooleanOrNull(data.is_default),
  }
}

export function projectReimbursement(value: unknown): RampReimbursement {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    user_id: toStringOrNull(data.user_id),
    user_email: toStringOrNull(data.user_email),
    user_full_name: toStringOrNull(data.user_full_name),
    entity_amount:
      data.entity_amount == null ? null : projectReimbursementAmount(data.entity_amount),
    merchant_amount:
      data.merchant_amount == null ? null : projectReimbursementAmount(data.merchant_amount),
    merchant: toStringOrNull(data.merchant),
    memo: toStringOrNull(data.memo),
    state: toStringOrNull(data.state),
    direction: toStringOrNull(data.direction),
    type: toStringOrNull(data.type),
    transaction_date: toStringOrNull(data.transaction_date),
    created_at: toStringOrNull(data.created_at),
    submitted_at: toStringOrNull(data.submitted_at),
    approved_at: toStringOrNull(data.approved_at),
    payment_processed_at: toStringOrNull(data.payment_processed_at),
    sync_status: toStringOrNull(data.sync_status),
    entity_id: toStringOrNull(data.entity_id),
    accounting_date: toStringOrNull(data.accounting_date),
    accounting_field_selections: projectAccountingFieldSelections(data.accounting_field_selections),
    employee_id: toStringOrNull(data.employee_id),
    merchant_id: toStringOrNull(data.merchant_id),
    payee_amount: projectOptionalCurrencyAmount(data.payee_amount),
    receipts: projectStringArray(data.receipts),
    fund_id: toStringOrNull(data.fund_id),
    trip_id: toStringOrNull(data.trip_id),
    synced_at: toStringOrNull(data.synced_at),
    updated_at: toStringOrNull(data.updated_at),
    funding_source: toStringOrNull(data.funding_source),
    payment_id: toStringOrNull(data.payment_id),
    payment_batch_id: toStringOrNull(data.payment_batch_id),
    distance: toNumberOrNull(data.distance),
    start_location: toStringOrNull(data.start_location),
    end_location: toStringOrNull(data.end_location),
  }
}

export function projectMemo(value: unknown): RampMemo {
  const data = toRecord(value)
  return {
    id: toStringOrNull(data.id),
    memo: toStringOrNull(data.memo),
  }
}
