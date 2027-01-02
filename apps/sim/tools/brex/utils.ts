import { toRecord } from '@sim/utils/object'
import type {
  BrexBudget,
  BrexCard,
  BrexInviteUserParams,
  BrexSpendLimit,
  BrexTransfer,
  BrexTrip,
  BrexUser,
  BrexVendor,
} from '@/tools/brex/types'
import { readJsonArray, readJsonObject } from '@/tools/shared/json-param'

export const BREX_API_BASE = 'https://api.brex.com'

/**
 * Builds the standard headers for Brex API requests.
 */
export function buildBrexHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

/**
 * Parses a Brex API response body, throwing a descriptive error for non-2xx responses.
 */
export async function parseBrexJson(response: Response) {
  if (!response.ok) {
    const text = await response.text()
    let message = text
    try {
      const parsed = JSON.parse(text)
      message = parsed.message ?? text
    } catch {
      message = text
    }
    throw new Error(`Brex API error (${response.status}): ${message}`)
  }
  return response.json()
}

/**
 * Appends a comma-separated value as repeated query parameters (Brex array syntax).
 */
export function appendBrexArrayParam(query: URLSearchParams, key: string, value?: string): void {
  if (!value) return
  for (const item of value.split(',')) {
    const trimmed = item.trim()
    if (trimmed) query.append(key, trimmed)
  }
}

/**
 * Appends standard cursor/limit pagination parameters to a query.
 */
export function appendBrexPagination(
  query: URLSearchParams,
  params: { cursor?: string; limit?: string }
): void {
  if (params.cursor) query.append('cursor', params.cursor)
  if (params.limit) query.append('limit', params.limit)
}

/**
 * Splits a comma-separated string of IDs into a trimmed, non-empty array for
 * use in a JSON request body (as opposed to repeated query parameters).
 */
export function splitBrexIdList(value?: string): string[] | undefined {
  if (!value) return undefined
  const ids = value
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
  return ids.length > 0 ? ids : undefined
}

/**
 * Converts a timestamp to the timezone-less date-time form the Brex Transactions
 * API requires (e.g., 2026-01-01T00:00:00). Brex rejects timezone-suffixed
 * timestamps on these endpoints, so offsets are converted to UTC and stripped.
 */
export function toBrexDateTime(value: string): string {
  const trimmed = value.trim()
  if (!/(?:z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) return trimmed
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return trimmed
  return parsed.toISOString().slice(0, 19)
}

/**
 * Reads a response whose success body Brex does not document (archive and
 * delete endpoints), returning `{}` when the body is empty or not JSON.
 */
export async function parseBrexOptionalJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) return parseBrexJson(response)
  const text = await response.text()
  if (!text) return {}
  try {
    return toRecord(JSON.parse(text))
  } catch {
    return {}
  }
}

/**
 * Accepts a JSON object or its JSON-string form (how a block field or a model
 * argument delivers it) and returns the object, or `undefined` when blank.
 */
export function parseBrexObjectParam(
  value: Record<string, unknown> | string | undefined | null,
  label: string
): Record<string, unknown> | undefined {
  return readJsonObject(value, `${label} must be a JSON object`)
}

/**
 * Accepts a JSON array or its JSON-string form and returns the array, or
 * `undefined` when blank or empty.
 */
export function parseBrexArrayParam(
  value: unknown[] | string | undefined | null,
  label: string
): unknown[] | undefined {
  const parsed = readJsonArray(value, `${label} must be a JSON array`)
  return parsed && parsed.length > 0 ? parsed : undefined
}

/**
 * True when an optional canvas value was left blank. Saved workflows can carry `null` or `''`
 * for a cleared field, which `Number()` would silently turn into `0`.
 */
export function isBlankBrexNumber(value: unknown): value is undefined | null | '' {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim())
}

/** Brex accepts `limit_buffer_percentage` only as a 0-100 integer; reject anything else before the request. */
export function toBrexLimitBufferPercentage(value: number): number {
  const percentage = Number(value)
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
    throw new Error('Limit buffer percentage must be a whole number from 0 to 100')
  }
  return percentage
}

/**
 * Splits comma-separated merchant names into Brex `LockedMerchantDetails`
 * entries (`[{ name }]`).
 */
export function toBrexMerchantDetails(value?: string): Array<{ name: string }> | undefined {
  return splitBrexIdList(value)?.map((name) => ({ name }))
}

/** Maps a Brex `UserResponse` to the camelCase user output shared by the user tools. */
export function mapBrexUser(data: BrexUser) {
  return {
    id: data.id ?? '',
    firstName: data.first_name ?? '',
    lastName: data.last_name ?? '',
    email: data.email ?? '',
    status: data.status ?? null,
    managerId: data.manager_id ?? null,
    departmentId: data.department_id ?? null,
    locationId: data.location_id ?? null,
    titleId: data.title_id ?? null,
    costCenterId: data.cost_center_id ?? null,
    legalEntityId: data.legal_entity_id ?? null,
    roleName: data.role_name ?? null,
    remoteDisplayId: data.remote_display_id ?? null,
    metadata: data.metadata ?? null,
  }
}

/** Maps a Brex `SpendBudget` to the camelCase budget output shared by the budget tools. */
export function mapBrexBudget(data: BrexBudget) {
  return {
    budgetId: data.budget_id ?? '',
    accountId: data.account_id ?? '',
    name: data.name ?? '',
    description: data.description ?? null,
    parentBudgetId: data.parent_budget_id ?? null,
    ownerUserIds: data.owner_user_ids ?? [],
    periodRecurrenceType: data.period_recurrence_type ?? '',
    startDate: data.start_date ?? null,
    endDate: data.end_date ?? null,
    amount: data.amount ?? null,
    spendBudgetStatus: data.spend_budget_status ?? '',
    limitType: data.limit_type ?? null,
  }
}

/** Maps a Brex `SpendLimit` to the camelCase output shared by the spend limit tools. */
export function mapBrexSpendLimit(data: BrexSpendLimit) {
  return {
    id: data.id ?? '',
    accountId: data.account_id ?? '',
    name: data.name ?? '',
    description: data.description ?? null,
    parentBudgetId: data.parent_budget_id ?? null,
    status: data.status ?? '',
    periodRecurrenceType: data.period_recurrence_type ?? '',
    spendType: data.spend_type ?? '',
    startDate: data.start_date ?? null,
    endDate: data.end_date ?? null,
    startTimeUtc: data.start_time_utc ?? null,
    endTimeUtc: data.end_time_utc ?? null,
    ownerUserIds: data.owner_user_ids ?? [],
    memberUserIds: data.member_user_ids ?? [],
    currentPeriodBalance: data.current_period_balance ?? null,
    authorizationSettings: data.authorization_settings ?? null,
    expenseVisibility: data.expense_visibility ?? null,
    authorizationVisibility: data.authorization_visibility ?? null,
    merchantCategoryControls: data.merchant_category_controls ?? null,
    transactionLimit: data.transaction_limit ?? null,
    limitIncreaseSetting: data.limit_increase_setting ?? null,
    autoTransferCardsSetting: data.auto_transfer_cards_setting ?? null,
    autoCreateLimitCardsSetting: data.auto_create_limit_cards_setting ?? null,
    expensePolicyId: data.expense_policy_id ?? null,
    limitIncreaseRequestPolicyId: data.limit_increase_request_policy_id ?? null,
    limitApprovalPolicyId: data.limit_approval_policy_id ?? null,
    legalEntityId: data.legal_entity_id ?? null,
    departmentId: data.department_id ?? null,
  }
}

/** Maps a Brex `VendorResponse` to the camelCase vendor output shared by the vendor tools. */
export function mapBrexVendor(data: BrexVendor) {
  return {
    id: data.id ?? '',
    companyName: data.company_name ?? null,
    email: data.email ?? null,
    phone: data.phone ?? null,
    paymentAccounts: data.payment_accounts ?? [],
  }
}

/** Maps a Brex `Transfer` to the camelCase transfer output shared by the transfer tools. */
export function mapBrexTransfer(data: BrexTransfer) {
  return {
    id: data.id ?? '',
    counterparty: data.counterparty ?? null,
    description: data.description ?? null,
    paymentType: data.payment_type ?? '',
    amount: data.amount ?? null,
    processDate: data.process_date ?? null,
    originatingAccount: data.originating_account ?? null,
    status: data.status ?? '',
    cancellationReason: data.cancellation_reason ?? null,
    estimatedDeliveryDate: data.estimated_delivery_date ?? null,
    creatorUserId: data.creator_user_id ?? null,
    createdAt: data.created_at ?? null,
    displayName: data.display_name ?? null,
    externalMemo: data.external_memo ?? null,
    isPproEnabled: data.is_ppro_enabled ?? null,
    imad: data.imad ?? null,
    omad: data.omad ?? null,
  }
}

/** Maps a Brex `Card` to the camelCase card output shared by the card tools. */
export function mapBrexCard(data: BrexCard) {
  return {
    id: data.id ?? '',
    owner: data.owner ?? null,
    status: data.status ?? null,
    lastFour: data.last_four ?? '',
    cardName: data.card_name ?? null,
    cardType: data.card_type ?? null,
    limitType: data.limit_type ?? null,
    spendControls: data.spend_controls ?? null,
    billingAddress: data.billing_address ?? null,
    mailingAddress: data.mailing_address ?? null,
    expirationDate: data.expiration_date ?? null,
    hasBeenTransferred: data.has_been_transferred ?? null,
    metadata: data.metadata ?? null,
    budgetId: data.budget_id ?? null,
    partner: data.partner ?? null,
    createdAt: data.created_at ?? null,
  }
}

/** Maps a Brex Travel `Trip` to the camelCase trip output. */
export function mapBrexTrip(data: BrexTrip) {
  return {
    id: data.id ?? '',
    name: data.name ?? null,
    status: data.status ?? '',
    bookerUserId: data.booker_user_id ?? '',
    traveler: data.traveler ?? null,
    version: data.version ?? null,
    createdAt: data.created_at ?? '',
    updatedAt: data.updated_at ?? '',
    billableAt: data.billable_at ?? null,
    startsAt: data.starts_at ?? null,
    endsAt: data.ends_at ?? null,
    tripReference: data.trip_reference ?? null,
  }
}

/**
 * The optional team assignments shared by Invite User and Update User, in
 * Brex's wire names. Blank fields are left out so an update leaves them unchanged.
 */
export function buildBrexUserAssignments(
  params: Pick<
    BrexInviteUserParams,
    | 'managerId'
    | 'departmentId'
    | 'locationId'
    | 'titleId'
    | 'costCenterId'
    | 'legalEntityId'
    | 'roleName'
    | 'metadata'
  >
): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (params.managerId) body.manager_id = params.managerId
  if (params.departmentId) body.department_id = params.departmentId
  if (params.locationId) body.location_id = params.locationId
  if (params.titleId) body.title_id = params.titleId
  if (params.costCenterId) body.cost_center_id = params.costCenterId
  if (params.legalEntityId) body.legal_entity_id = params.legalEntityId
  if (params.roleName) body.role_name = params.roleName
  const metadata = parseBrexObjectParam(params.metadata, 'Metadata')
  if (metadata) body.metadata = metadata
  return body
}
