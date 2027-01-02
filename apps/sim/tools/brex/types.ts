import type {
  mapBrexBudget,
  mapBrexCard,
  mapBrexSpendLimit,
  mapBrexTransfer,
  mapBrexTrip,
  mapBrexUser,
  mapBrexVendor,
} from '@/tools/brex/utils'
import type { OutputProperty, ToolResponse } from '@/tools/types'

export interface BrexPaginationParams {
  apiKey: string
  cursor?: string
  limit?: string
}

interface BrexMoney {
  amount: number
  currency: string | null
}

interface BrexExpenseReceipt {
  id: string
  download_uris?: string[]
}

interface BrexExpense {
  id: string
  memo: string | null
  status: string | null
  payment_status: string | null
  expense_type: string | null
  category: string | null
  merchant_id: string | null
  merchant: { raw_descriptor: string; mcc: string; country: string } | null
  budget_id: string | null
  budget: { id: string; name: string } | null
  department_id: string | null
  department: { id: string; name: string } | null
  location_id: string | null
  location: { id: string; name: string } | null
  user_id: string | null
  user: { id: string; first_name: string; last_name: string } | null
  original_amount: BrexMoney | null
  billing_amount: BrexMoney | null
  purchased_amount: BrexMoney | null
  usd_equivalent_amount: BrexMoney | null
  budget_amount: BrexMoney | null
  cost_center_id: string | null
  cost_center: { id: string; name: string } | null
  purchased_at: string | null
  updated_at: string
  payment_posted_at: string | null
  approved_at: string | null
  submitted_at: string | null
  completion_date: string | null
  exported_at: string | null
  derived_compliance_status: string | null
  trip_id: string | null
  booking_id: string | null
  card_transaction_reference_id: string | null
  receipts: BrexExpenseReceipt[]
  dashboard_url: string
}

interface BrexCardTransaction {
  id: string
  card_id: string | null
  description: string
  amount: BrexMoney
  initiated_at_date: string
  posted_at_date: string
  type: string | null
  merchant: { raw_descriptor: string; mcc: string; country: string } | null
  expense_id: string | null
}

interface BrexCashTransaction {
  id: string
  description: string
  amount: BrexMoney | null
  initiated_at_date: string
  posted_at_date: string
  type: string | null
  transfer_id: string | null
}

interface BrexCardAccount {
  id: string
  status: string | null
  current_balance: BrexMoney | null
  available_balance: BrexMoney | null
  account_limit: BrexMoney | null
  current_statement_period: { start_date: string; end_date: string }
}

interface BrexCashAccount {
  id: string
  name: string
  status: string | null
  current_balance: BrexMoney
  available_balance: BrexMoney
  account_number: string
  routing_number: string
  primary: boolean
  account_type: string | null
}

interface BrexSpendLimitPeriodBalance {
  start_date: string | null
  end_date: string | null
  start_time: string | null
  end_time: string | null
  amount_spent: BrexMoney | null
  rollover_amount: BrexMoney | null
}

export interface BrexUser {
  id: string
  first_name: string
  last_name: string
  email: string
  status: string | null
  manager_id: string | null
  department_id: string | null
  location_id: string | null
  title_id: string | null
  cost_center_id: string | null
  legal_entity_id: string | null
  role_name: string | null
  metadata: Record<string, string> | null
  remote_display_id: string | null
}

interface BrexDepartment {
  id: string
  name: string
  description: string | null
}

interface BrexLocation {
  id: string
  name: string
  description: string | null
}

export interface BrexBudget {
  budget_id: string
  account_id: string
  name: string
  description: string | null
  parent_budget_id: string | null
  owner_user_ids: string[]
  period_recurrence_type: string
  start_date: string | null
  end_date: string | null
  amount: BrexMoney | null
  spend_budget_status: string
  limit_type: string | null
}

export interface BrexSpendLimit {
  id: string
  account_id: string
  name: string
  description: string | null
  parent_budget_id: string | null
  status: string
  period_recurrence_type: string
  spend_type: string
  start_date: string | null
  end_date: string | null
  start_time_utc: string | null
  end_time_utc: string | null
  owner_user_ids: string[]
  member_user_ids: string[]
  current_period_balance: BrexSpendLimitPeriodBalance | null
  authorization_settings: Record<string, unknown> | null
  expense_visibility: string
  authorization_visibility: string
  merchant_category_controls: Record<string, unknown> | null
  transaction_limit: BrexMoney | null
  limit_increase_setting: string
  auto_transfer_cards_setting: string
  auto_create_limit_cards_setting: string
  expense_policy_id: string
  limit_increase_request_policy_id: string | null
  limit_approval_policy_id: string | null
  legal_entity_id: string | null
  department_id: string | null
}

export interface BrexVendor {
  id: string
  company_name: string | null
  email: string | null
  phone: string | null
  payment_accounts: unknown[]
}

export interface BrexTransfer {
  id: string
  counterparty: Record<string, unknown> | null
  description: string | null
  payment_type: string
  amount: BrexMoney
  process_date: string | null
  originating_account: Record<string, unknown>
  status: string
  cancellation_reason: string | null
  estimated_delivery_date: string | null
  creator_user_id: string | null
  created_at: string | null
  display_name: string | null
  external_memo: string | null
  is_ppro_enabled: boolean | null
  imad: string | null
  omad: string | null
}

export interface BrexCard {
  id: string
  owner: Record<string, unknown>
  status: string | null
  last_four: string
  card_name: string | null
  card_type: string | null
  limit_type: string
  spend_controls: Record<string, unknown> | null
  billing_address: Record<string, unknown>
  mailing_address: Record<string, unknown> | null
  expiration_date: Record<string, unknown>
  has_been_transferred: boolean | null
  metadata: Record<string, string> | null
  budget_id: string | null
  partner: string | null
  created_at: string
}

interface BrexCostCenter {
  id: string
  name: string
}

interface BrexLegalEntity {
  id: string
  displayName: string
  billingAddress: Record<string, unknown>
  createdAt: string
  status: string
  isDefault: boolean | null
}

export interface BrexTrip {
  id: string
  created_at: string
  updated_at: string
  name: string | null
  booker_user_id: string
  status: string
  traveler: Record<string, unknown> | null
  version: number
  billable_at: string | null
  starts_at: string | null
  ends_at: string | null
  trip_reference: string | null
}

interface BrexStatement {
  id: string
  start_balance: BrexMoney | null
  end_balance: BrexMoney | null
  period: { start_date: string; end_date: string }
}

interface BrexTitle {
  id: string
  name: string
}

export interface BrexListExpensesParams extends BrexPaginationParams {
  userIds?: string
  budgetIds?: string
  expenseTypes?: string
  statuses?: string
  paymentStatuses?: string
  complianceStatuses?: string
  purchasedAtStart?: string
  purchasedAtEnd?: string
  updatedAtStart?: string
  updatedAtEnd?: string
}

export interface BrexGetExpenseParams {
  apiKey: string
  expenseId: string
}

export interface BrexUpdateExpenseParams {
  apiKey: string
  expenseId: string
  memo: string
}

export interface BrexUploadReceiptParams {
  apiKey: string
  expenseId: string
  file?: unknown
  receiptName?: string
}

export interface BrexMatchReceiptParams {
  apiKey: string
  file?: unknown
  receiptName?: string
}

export interface BrexListCardTransactionsParams extends BrexPaginationParams {
  userIds?: string
  postedAtStart?: string
}

export interface BrexListCashTransactionsParams extends BrexPaginationParams {
  accountId: string
  postedAtStart?: string
}

export interface BrexListUsersParams extends BrexPaginationParams {
  email?: string
  name?: string
  statuses?: string
  departmentIds?: string
  locationIds?: string
  managerIds?: string
}

export interface BrexGetUserParams {
  apiKey: string
  userId: string
}

export interface BrexNameFilterParams extends BrexPaginationParams {
  name?: string
}

export interface BrexListSpendLimitsParams extends BrexPaginationParams {
  memberUserIds?: string
}

export interface BrexApiKeyParams {
  apiKey: string
}

export interface BrexGetCashAccountParams {
  apiKey: string
  accountId?: string
}

export interface BrexListCardsParams extends BrexPaginationParams {
  userId?: string
}

export interface BrexListCashStatementsParams extends BrexPaginationParams {
  accountId: string
}

export interface BrexGetBudgetParams {
  apiKey: string
  budgetId: string
}

export interface BrexGetSpendLimitParams {
  apiKey: string
  spendLimitId: string
}

export interface BrexGetVendorParams {
  apiKey: string
  vendorId: string
}

export interface BrexGetTransferParams {
  apiKey: string
  transferId: string
}

export interface BrexCreateTransferParams {
  apiKey: string
  cashAccountId: string
  vendorPaymentInstrumentId: string
  amount: number
  currency?: string
  description: string
  externalMemo: string
  approvalType?: string
  isPproEnabled?: boolean
}

export interface BrexCreateBudgetParams {
  apiKey: string
  name: string
  description: string
  parentBudgetId: string
  periodRecurrenceType: string
  amount: number
  currency?: string
  ownerUserIds?: string
  startDate?: string
  endDate?: string
}

export interface BrexUpdateBudgetParams {
  apiKey: string
  budgetId: string
  name?: string
  description?: string
  parentBudgetId?: string
  periodRecurrenceType?: string
  amount?: number
  currency?: string
  ownerUserIds?: string
  startDate?: string
  endDate?: string
}

export interface BrexArchiveBudgetParams {
  apiKey: string
  budgetId: string
}

export interface BrexCreateSpendLimitParams {
  apiKey: string
  name: string
  periodRecurrenceType: string
  spendType: string
  expenseVisibility: string
  authorizationVisibility: string
  limitIncreaseSetting: string
  autoTransferCardsSetting: string
  autoCreateLimitCardsSetting: string
  expensePolicyId: string
  baseLimitAmount: number
  currency?: string
  authorizationType: string
  rolloverRefreshRate: string
  limitBufferPercentage?: number
  description?: string
  parentBudgetId?: string
  startDate?: string
  endDate?: string
  transactionLimitAmount?: number
  ownerUserIds?: string
  memberUserIds?: string
  legalEntityId?: string
  departmentId?: string
}

export interface BrexUpdateSpendLimitParams {
  apiKey: string
  spendLimitId: string
  name?: string
  description?: string
  periodRecurrenceType?: string
  startDate?: string
  endDate?: string
  spendType?: string
  expenseVisibility?: string
  authorizationVisibility?: string
  limitIncreaseSetting?: string
  autoTransferCardsSetting?: string
  autoCreateLimitCardsSetting?: string
  expensePolicyId?: string
  baseLimitAmount?: number
  currency?: string
  authorizationType?: string
  rolloverRefreshRate?: string
  limitBufferPercentage?: number
  transactionLimitAmount?: number
  ownerUserIds?: string
  memberUserIds?: string
  legalEntityId?: string
  departmentId?: string
}

export interface BrexCreateVendorParams {
  apiKey: string
  companyName: string
  email?: string
  phone?: string
  paymentAccounts?: unknown[] | string
}

export interface BrexUpdateVendorParams {
  apiKey: string
  vendorId: string
  companyName?: string
  email?: string
  phone?: string
  beneficiaryName?: string
  paymentAccounts?: unknown[] | string
}

export interface BrexGetCardParams {
  apiKey: string
  cardId: string
}

export interface BrexCreateCardParams {
  apiKey: string
  userId: string
  cardName: string
  cardType: string
  limitType: string
  spendLimitAmount?: number
  currency?: string
  spendDuration?: string
  lockAfterDate?: string
  parentBudgetId?: string
  policyId?: string
  allowedMerchants?: string
  blockedMerchants?: string
  mailingAddress?: Record<string, unknown> | string
  metadata?: Record<string, unknown> | string
}

export interface BrexUpdateCardParams {
  apiKey: string
  cardId: string
  spendLimitAmount?: number
  currency?: string
  spendDuration?: string
  lockAfterDate?: string
  allowedMerchants?: string
  blockedMerchants?: string
  metadata?: Record<string, unknown> | string
}

export interface BrexChangeCardStatusParams {
  apiKey: string
  cardId: string
  reason: string
  description?: string
}

export interface BrexInviteUserParams {
  apiKey: string
  firstName: string
  lastName: string
  email: string
  managerId?: string
  departmentId?: string
  locationId?: string
  titleId?: string
  costCenterId?: string
  legalEntityId?: string
  roleName?: string
  metadata?: Record<string, unknown> | string
}

export interface BrexUpdateUserParams {
  apiKey: string
  userId: string
  status?: string
  managerId?: string
  departmentId?: string
  locationId?: string
  titleId?: string
  costCenterId?: string
  legalEntityId?: string
  roleName?: string
  metadata?: Record<string, unknown> | string
}

export interface BrexListTripsParams extends BrexPaginationParams {
  lastUpdatedAfter?: string
}

export interface BrexGetTripParams {
  apiKey: string
  tripId: string
}

export interface BrexListExpensesResponse extends ToolResponse {
  output: {
    items: BrexExpense[]
    nextCursor: string | null
  }
}

export interface BrexGetExpenseResponse extends ToolResponse {
  output: {
    id: string
    memo: string | null
    status: string | null
    paymentStatus: string | null
    expenseType: string | null
    category: string | null
    merchantId: string | null
    merchant: BrexExpense['merchant']
    budgetId: string | null
    budget: BrexExpense['budget']
    departmentId: string | null
    department: BrexExpense['department']
    locationId: string | null
    location: BrexExpense['location']
    userId: string | null
    user: BrexExpense['user']
    originalAmount: BrexMoney | null
    billingAmount: BrexMoney | null
    purchasedAmount: BrexMoney | null
    usdEquivalentAmount: BrexMoney | null
    budgetAmount: BrexMoney | null
    costCenterId: string | null
    costCenter: BrexExpense['cost_center']
    purchasedAt: string | null
    updatedAt: string
    paymentPostedAt: string | null
    approvedAt: string | null
    submittedAt: string | null
    completionDate: string | null
    exportedAt: string | null
    derivedComplianceStatus: string | null
    tripId: string | null
    bookingId: string | null
    cardTransactionReferenceId: string | null
    receipts: BrexExpenseReceipt[]
    dashboardUrl: string
  }
}

export interface BrexUpdateExpenseResponse extends ToolResponse {
  output: {
    id: string
    memo: string | null
    status: string | null
    paymentStatus: string | null
    category: string | null
    merchantId: string | null
    budgetId: string | null
    departmentId: string | null
    locationId: string | null
    originalAmount: BrexMoney | null
    billingAmount: BrexMoney | null
    purchasedAt: string | null
    updatedAt: string
  }
}

export interface BrexUploadReceiptResponse extends ToolResponse {
  output: {
    receiptId: string
    receiptName: string
    expenseId: string | null
  }
}

export interface BrexListCardTransactionsResponse extends ToolResponse {
  output: {
    items: BrexCardTransaction[]
    nextCursor: string | null
  }
}

export interface BrexListCashTransactionsResponse extends ToolResponse {
  output: {
    items: BrexCashTransaction[]
    nextCursor: string | null
  }
}

export interface BrexListCardAccountsResponse extends ToolResponse {
  output: {
    accounts: BrexCardAccount[]
  }
}

export interface BrexListCashAccountsResponse extends ToolResponse {
  output: {
    items: BrexCashAccount[]
    nextCursor: string | null
  }
}

export interface BrexListUsersResponse extends ToolResponse {
  output: {
    items: BrexUser[]
    nextCursor: string | null
  }
}

type BrexUserOutput = ReturnType<typeof mapBrexUser>

export interface BrexGetUserResponse extends ToolResponse {
  output: BrexUserOutput
}

export interface BrexListDepartmentsResponse extends ToolResponse {
  output: {
    items: BrexDepartment[]
    nextCursor: string | null
  }
}

export interface BrexListLocationsResponse extends ToolResponse {
  output: {
    items: BrexLocation[]
    nextCursor: string | null
  }
}

export interface BrexListBudgetsResponse extends ToolResponse {
  output: {
    items: BrexBudget[]
    nextCursor: string | null
  }
}

export interface BrexListSpendLimitsResponse extends ToolResponse {
  output: {
    items: BrexSpendLimit[]
    nextCursor: string | null
  }
}

export interface BrexListVendorsResponse extends ToolResponse {
  output: {
    items: BrexVendor[]
    nextCursor: string | null
  }
}

export interface BrexListTransfersResponse extends ToolResponse {
  output: {
    items: BrexTransfer[]
    nextCursor: string | null
  }
}

export interface BrexGetCompanyResponse extends ToolResponse {
  output: {
    id: string
    legalName: string
    mailingAddress: Record<string, unknown> | null
    accountType: string | null
  }
}

export interface BrexListCardsResponse extends ToolResponse {
  output: {
    items: BrexCard[]
    nextCursor: string | null
  }
}

export interface BrexListTitlesResponse extends ToolResponse {
  output: {
    items: BrexTitle[]
    nextCursor: string | null
  }
}

export interface BrexGetCashAccountResponse extends ToolResponse {
  output: {
    id: string
    name: string
    status: string | null
    currentBalance: BrexMoney
    availableBalance: BrexMoney
    accountNumber: string
    routingNumber: string
    primary: boolean
    accountType: string | null
  }
}

export interface BrexListStatementsResponse extends ToolResponse {
  output: {
    items: BrexStatement[]
    nextCursor: string | null
  }
}

type BrexBudgetOutput = ReturnType<typeof mapBrexBudget>

export interface BrexGetBudgetResponse extends ToolResponse {
  output: BrexBudgetOutput
}

type BrexSpendLimitOutput = ReturnType<typeof mapBrexSpendLimit>

export interface BrexGetSpendLimitResponse extends ToolResponse {
  output: BrexSpendLimitOutput
}

type BrexVendorOutput = ReturnType<typeof mapBrexVendor>

export interface BrexGetVendorResponse extends ToolResponse {
  output: BrexVendorOutput
}

type BrexTransferOutput = ReturnType<typeof mapBrexTransfer>

export interface BrexGetTransferResponse extends ToolResponse {
  output: BrexTransferOutput
}

export interface BrexArchiveBudgetResponse extends ToolResponse {
  output: {
    budgetId: string
    spendBudgetStatus: string | null
  }
}

export interface BrexArchiveSpendLimitResponse extends ToolResponse {
  output: {
    id: string
    status: string | null
  }
}

export interface BrexDeleteVendorResponse extends ToolResponse {
  output: {
    id: string
    deleted: boolean
  }
}

type BrexCardOutput = ReturnType<typeof mapBrexCard>

export interface BrexCardResponse extends ToolResponse {
  output: BrexCardOutput
}

export interface BrexListCostCentersResponse extends ToolResponse {
  output: {
    items: BrexCostCenter[]
    nextCursor: string | null
  }
}

export interface BrexListLegalEntitiesResponse extends ToolResponse {
  output: {
    items: BrexLegalEntity[]
    nextCursor: string | null
  }
}

export interface BrexListTripsResponse extends ToolResponse {
  output: {
    items: BrexTrip[]
    nextCursor: string | null
  }
}

type BrexTripOutput = ReturnType<typeof mapBrexTrip>

export interface BrexGetTripResponse extends ToolResponse {
  output: BrexTripOutput
}

export const BREX_MONEY_PROPERTIES: Record<string, OutputProperty> = {
  amount: {
    type: 'number',
    description: 'Amount in the smallest unit of the currency (e.g., cents for USD)',
  },
  currency: {
    type: 'string',
    description: 'ISO 4217 currency code (e.g., USD)',
    optional: true,
  },
}

const BREX_SPEND_LIMIT_PERIOD_BALANCE_PROPERTIES: Record<string, OutputProperty> = {
  start_date: { type: 'string', description: 'Start date of the current period', optional: true },
  end_date: { type: 'string', description: 'End date of the current period', optional: true },
  start_time: {
    type: 'string',
    description: 'Start time of the current period (ISO 8601)',
    optional: true,
  },
  end_time: {
    type: 'string',
    description: 'End time of the current period (ISO 8601)',
    optional: true,
  },
  amount_spent: {
    type: 'json',
    description: 'Amount spent in the current period',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  rollover_amount: {
    type: 'json',
    description: 'Amount rolled over from previous periods',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
}

export const BREX_EXPENSE_ITEM_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique expense ID' },
  memo: { type: 'string', description: 'Memo on the expense', optional: true },
  status: {
    type: 'string',
    description:
      'Expense status (DRAFT, SUBMITTED, APPROVED, OUT_OF_POLICY, VOID, CANCELED, SPLIT, SETTLED)',
    optional: true,
  },
  payment_status: {
    type: 'string',
    description:
      'Payment status (NOT_STARTED, PROCESSING, CANCELED, DECLINED, CLEARED, REFUNDING, REFUNDED, CASH_ADVANCE, CREDITED, AWAITING_PAYMENT, SCHEDULED, HELD)',
    optional: true,
  },
  expense_type: {
    type: 'string',
    description: 'Expense type (CARD, BILLPAY, REIMBURSEMENT, CLAWBACK, UNSET)',
    optional: true,
  },
  category: {
    type: 'string',
    description:
      'Expense category (e.g., RESTAURANTS, RECURRING_SOFTWARE_AND_SAAS, AIRLINE_EXPENSES)',
    optional: true,
  },
  merchant: {
    type: 'json',
    description: 'Merchant details',
    optional: true,
    properties: {
      raw_descriptor: { type: 'string', description: 'Raw merchant descriptor' },
      mcc: { type: 'string', description: 'Merchant category code' },
      country: { type: 'string', description: 'Merchant country' },
    },
  },
  user: {
    type: 'json',
    description: 'User who made the expense',
    optional: true,
    properties: {
      id: { type: 'string', description: 'User ID' },
      first_name: { type: 'string', description: 'First name' },
      last_name: { type: 'string', description: 'Last name' },
    },
  },
  budget: {
    type: 'json',
    description: 'Budget the expense belongs to',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Budget ID' },
      name: { type: 'string', description: 'Budget name' },
    },
  },
  department: {
    type: 'json',
    description: 'Department of the expense owner',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Department ID' },
      name: { type: 'string', description: 'Department name' },
    },
  },
  location: {
    type: 'json',
    description: 'Location of the expense owner',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Location ID' },
      name: { type: 'string', description: 'Location name' },
    },
  },
  original_amount: {
    type: 'json',
    description: 'Original transaction amount',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  billing_amount: {
    type: 'json',
    description: 'Amount billed to the account',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  purchased_amount: {
    type: 'json',
    description: 'Amount at the time of purchase',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  receipts: {
    type: 'array',
    description: 'Receipts attached to the expense',
    optional: true,
    items: {
      type: 'json',
      properties: {
        id: { type: 'string', description: 'Receipt ID' },
        download_uris: { type: 'array', description: 'Pre-signed receipt download URLs' },
      },
    },
  },
  usd_equivalent_amount: {
    type: 'json',
    description: 'USD equivalent amount',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  budget_amount: {
    type: 'json',
    description: 'Amount counted against the budget',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  cost_center: {
    type: 'json',
    description: 'Cost center of the expense',
    optional: true,
    properties: {
      id: { type: 'string', description: 'Cost center ID' },
      name: { type: 'string', description: 'Cost center name' },
    },
  },
  purchased_at: { type: 'string', description: 'Purchase timestamp (ISO 8601)', optional: true },
  updated_at: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  payment_posted_at: {
    type: 'string',
    description: 'Timestamp the payment was posted (ISO 8601)',
    optional: true,
  },
  submitted_at: { type: 'string', description: 'Submission timestamp (ISO 8601)', optional: true },
  approved_at: { type: 'string', description: 'Approval timestamp (ISO 8601)', optional: true },
  derived_compliance_status: {
    type: 'string',
    description: 'Compliance status (COMPLETED, DOCUMENTATION_DUE, REVIEW_DUE)',
    optional: true,
  },
  trip_id: { type: 'string', description: 'Trip ID for a trip expense', optional: true },
  dashboard_url: { type: 'string', description: 'Link to the expense in the Brex dashboard' },
}

export const BREX_CARD_TRANSACTION_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique transaction ID' },
  card_id: { type: 'string', description: 'ID of the card used', optional: true },
  description: { type: 'string', description: 'Transaction description' },
  amount: {
    type: 'json',
    description: 'Transaction amount',
    properties: BREX_MONEY_PROPERTIES,
  },
  initiated_at_date: { type: 'string', description: 'Date the transaction was initiated' },
  posted_at_date: { type: 'string', description: 'Date the transaction was posted' },
  type: {
    type: 'string',
    description:
      'Transaction type (PURCHASE, REFUND, CHARGEBACK, REWARDS_CREDIT, COLLECTION, BNPL_FEE)',
    optional: true,
  },
  merchant: {
    type: 'json',
    description: 'Merchant details',
    optional: true,
    properties: {
      raw_descriptor: { type: 'string', description: 'Raw merchant descriptor' },
      mcc: { type: 'string', description: 'Merchant category code' },
      country: { type: 'string', description: 'Merchant country' },
    },
  },
  expense_id: { type: 'string', description: 'Associated expense ID', optional: true },
  usd_equivalent_amount: {
    type: 'json',
    description: 'Transaction amount in USD (an estimate when neither currency is USD)',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  card_metadata: {
    type: 'json',
    description: 'Key-value metadata set on the card used',
    optional: true,
  },
  card_transaction_operation_reference_id: {
    type: 'string',
    description: 'Card transaction operation reference ID',
    optional: true,
  },
}

export const BREX_CASH_TRANSACTION_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique transaction ID' },
  description: { type: 'string', description: 'Transaction description' },
  amount: {
    type: 'json',
    description: 'Transaction amount',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  initiated_at_date: { type: 'string', description: 'Date the transaction was initiated' },
  posted_at_date: { type: 'string', description: 'Date the transaction was posted' },
  type: { type: 'string', description: 'Transaction type', optional: true },
  transfer_id: { type: 'string', description: 'Associated transfer ID', optional: true },
}

export const BREX_USER_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique user ID' },
  first_name: { type: 'string', description: 'First name' },
  last_name: { type: 'string', description: 'Last name' },
  email: { type: 'string', description: 'Email address' },
  status: {
    type: 'string',
    description: 'User status (INVITED, ACTIVE, DISABLED, PENDING_ACTIVATION, INACTIVE, ARCHIVED)',
    optional: true,
  },
  manager_id: { type: 'string', description: 'ID of the manager', optional: true },
  department_id: { type: 'string', description: 'Department ID', optional: true },
  location_id: { type: 'string', description: 'Location ID', optional: true },
  title_id: { type: 'string', description: 'Title ID', optional: true },
  cost_center_id: { type: 'string', description: 'Cost center ID', optional: true },
  legal_entity_id: { type: 'string', description: 'Legal entity ID', optional: true },
  role_name: {
    type: 'string',
    description: 'Role as shown in the Brex dashboard (e.g., Employee, Card admin)',
    optional: true,
  },
  remote_display_id: {
    type: 'string',
    description: 'Identifier shown in the connected IDP or HR system',
    optional: true,
  },
  metadata: { type: 'json', description: 'Custom key-value attributes', optional: true },
}

export const BREX_USER_OUTPUTS: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique user ID' },
  firstName: { type: 'string', description: 'First name' },
  lastName: { type: 'string', description: 'Last name' },
  email: { type: 'string', description: 'Email address' },
  status: {
    type: 'string',
    description: 'User status (INVITED, ACTIVE, DISABLED, PENDING_ACTIVATION, INACTIVE, ARCHIVED)',
    optional: true,
  },
  managerId: { type: 'string', description: 'ID of the manager', optional: true },
  departmentId: { type: 'string', description: 'Department ID', optional: true },
  locationId: { type: 'string', description: 'Location ID', optional: true },
  titleId: { type: 'string', description: 'Title ID', optional: true },
  costCenterId: { type: 'string', description: 'Cost center ID', optional: true },
  legalEntityId: { type: 'string', description: 'Legal entity ID', optional: true },
  roleName: {
    type: 'string',
    description: 'Role as shown in the Brex dashboard (e.g., Employee, Card admin)',
    optional: true,
  },
  remoteDisplayId: {
    type: 'string',
    description: 'Identifier shown in the connected IDP or HR system',
    optional: true,
  },
  metadata: { type: 'json', description: 'Custom key-value attributes', optional: true },
}

export const BREX_ADDRESS_PROPERTIES: Record<string, OutputProperty> = {
  line1: { type: 'string', description: 'Address line 1', optional: true },
  line2: { type: 'string', description: 'Address line 2', optional: true },
  city: { type: 'string', description: 'City', optional: true },
  state: { type: 'string', description: 'State or region', optional: true },
  country: { type: 'string', description: 'Two-letter country code', optional: true },
  postal_code: { type: 'string', description: 'ZIP or postal code', optional: true },
  phone_number: { type: 'string', description: 'Phone number', optional: true },
}

const BREX_CARD_STATUS_DESCRIPTION = 'Card status (ACTIVE, SHIPPED, LOCKED, TERMINATED)'

export const BREX_CARD_ITEM_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique card ID' },
  owner: { type: 'json', description: 'Card owner (type, user_id)' },
  status: { type: 'string', description: BREX_CARD_STATUS_DESCRIPTION, optional: true },
  last_four: { type: 'string', description: 'Last four digits of the card number' },
  card_name: { type: 'string', description: 'Card name', optional: true },
  created_at: { type: 'string', description: 'Card creation timestamp' },
  card_type: { type: 'string', description: 'Card type (VIRTUAL or PHYSICAL)', optional: true },
  limit_type: { type: 'string', description: 'Limit type (CARD or USER)' },
  spend_controls: {
    type: 'json',
    description:
      'Spend controls on the card (spend_limit, spend_available, spend_duration, lock_after_date, allowed/blocked merchants)',
    optional: true,
  },
  billing_address: {
    type: 'json',
    description: 'Billing address of the card',
    properties: BREX_ADDRESS_PROPERTIES,
  },
  mailing_address: {
    type: 'json',
    description: 'Mailing address of a physical card',
    optional: true,
    properties: BREX_ADDRESS_PROPERTIES,
  },
  expiration_date: { type: 'json', description: 'Card expiration date (month, year)' },
  has_been_transferred: {
    type: 'boolean',
    description: 'Whether the card has been transferred',
    optional: true,
  },
  metadata: { type: 'json', description: 'Key-value metadata on the card', optional: true },
  budget_id: { type: 'string', description: 'Associated budget ID', optional: true },
  partner: { type: 'string', description: 'Partner that manages the card', optional: true },
}

export const BREX_CARD_OUTPUTS: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique card ID' },
  owner: { type: 'json', description: 'Card owner (type, user_id)', optional: true },
  status: { type: 'string', description: BREX_CARD_STATUS_DESCRIPTION, optional: true },
  lastFour: { type: 'string', description: 'Last four digits of the card number' },
  cardName: { type: 'string', description: 'Card name', optional: true },
  cardType: { type: 'string', description: 'Card type (VIRTUAL or PHYSICAL)', optional: true },
  limitType: { type: 'string', description: 'Limit type (CARD or USER)', optional: true },
  spendControls: {
    type: 'json',
    description:
      'Spend controls on the card (spend_limit, spend_available, spend_duration, lock_after_date, allowed/blocked merchants)',
    optional: true,
  },
  billingAddress: {
    type: 'json',
    description: 'Billing address of the card',
    optional: true,
    properties: BREX_ADDRESS_PROPERTIES,
  },
  mailingAddress: {
    type: 'json',
    description: 'Mailing address of a physical card',
    optional: true,
    properties: BREX_ADDRESS_PROPERTIES,
  },
  expirationDate: {
    type: 'json',
    description: 'Card expiration date',
    optional: true,
    properties: {
      month: { type: 'number', description: 'Expiration month' },
      year: { type: 'number', description: 'Expiration year' },
    },
  },
  hasBeenTransferred: {
    type: 'boolean',
    description: 'Whether the card has been transferred',
    optional: true,
  },
  metadata: { type: 'json', description: 'Key-value metadata on the card', optional: true },
  budgetId: { type: 'string', description: 'Associated budget ID', optional: true },
  partner: { type: 'string', description: 'Partner that manages the card', optional: true },
  createdAt: { type: 'string', description: 'Card creation timestamp', optional: true },
}

export const BREX_BUDGET_OUTPUTS: Record<string, OutputProperty> = {
  budgetId: { type: 'string', description: 'Unique budget ID' },
  accountId: { type: 'string', description: 'Account ID the budget belongs to' },
  name: { type: 'string', description: 'Budget name' },
  description: { type: 'string', description: 'Budget description', optional: true },
  parentBudgetId: { type: 'string', description: 'Parent budget ID', optional: true },
  ownerUserIds: { type: 'array', description: 'User IDs of the budget owners' },
  periodRecurrenceType: {
    type: 'string',
    description: 'Budget period recurrence (WEEKLY, MONTHLY, QUARTERLY, YEARLY, ONE_TIME)',
  },
  startDate: { type: 'string', description: 'Budget start date', optional: true },
  endDate: { type: 'string', description: 'Budget end date', optional: true },
  amount: {
    type: 'json',
    description: 'Budget amount',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  spendBudgetStatus: {
    type: 'string',
    description: 'Budget status (ACTIVE, ARCHIVED, DELETED, EXPIRED)',
  },
  limitType: { type: 'string', description: 'Budget limit type (HARD or SOFT)', optional: true },
}

const BREX_SPEND_LIMIT_AUTHORIZATION_SETTINGS_DESCRIPTION =
  'Authorization settings (base_limit, limit_buffer_percentage, authorization_type, rollover_refresh_rate, limit_with_increases)'

export const BREX_SPEND_LIMIT_ITEM_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique spend limit ID' },
  account_id: { type: 'string', description: 'Account ID the spend limit belongs to' },
  name: { type: 'string', description: 'Spend limit name' },
  description: { type: 'string', description: 'Spend limit description', optional: true },
  parent_budget_id: { type: 'string', description: 'Parent budget ID', optional: true },
  status: {
    type: 'string',
    description: 'Spend limit status (ACTIVE, EXPIRED, ARCHIVED, DELETED)',
  },
  period_recurrence_type: {
    type: 'string',
    description: 'Period recurrence (PER_WEEK, PER_MONTH, PER_QUARTER, PER_YEAR, ONE_TIME)',
  },
  spend_type: { type: 'string', description: 'Spend type of the limit' },
  start_date: { type: 'string', description: 'Spend limit start date', optional: true },
  end_date: { type: 'string', description: 'Spend limit end date', optional: true },
  owner_user_ids: { type: 'array', description: 'User IDs of the spend limit owners' },
  member_user_ids: { type: 'array', description: 'User IDs of the spend limit members' },
  current_period_balance: {
    type: 'json',
    description: 'Spend and rollover amounts for the current period',
    optional: true,
    properties: BREX_SPEND_LIMIT_PERIOD_BALANCE_PROPERTIES,
  },
  authorization_settings: {
    type: 'json',
    description: BREX_SPEND_LIMIT_AUTHORIZATION_SETTINGS_DESCRIPTION,
    optional: true,
  },
  expense_visibility: { type: 'string', description: 'Expense visibility (SHARED, PRIVATE)' },
  authorization_visibility: {
    type: 'string',
    description: 'Authorization visibility (PUBLIC, PRIVATE)',
  },
  transaction_limit: {
    type: 'json',
    description: 'Per-transaction limit',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  limit_increase_setting: {
    type: 'string',
    description: 'Whether members can request limit increases (ENABLED, DISABLED)',
  },
  expense_policy_id: { type: 'string', description: 'Expense policy ID' },
  legal_entity_id: { type: 'string', description: 'Legal entity ID', optional: true },
  department_id: { type: 'string', description: 'Department ID', optional: true },
}

export const BREX_SPEND_LIMIT_OUTPUTS: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique spend limit ID' },
  accountId: { type: 'string', description: 'Account ID the spend limit belongs to' },
  name: { type: 'string', description: 'Spend limit name' },
  description: { type: 'string', description: 'Spend limit description', optional: true },
  parentBudgetId: { type: 'string', description: 'Parent budget ID', optional: true },
  status: {
    type: 'string',
    description: 'Spend limit status (ACTIVE, EXPIRED, ARCHIVED, DELETED)',
  },
  periodRecurrenceType: {
    type: 'string',
    description: 'Period recurrence (PER_WEEK, PER_MONTH, PER_QUARTER, PER_YEAR, ONE_TIME)',
  },
  spendType: {
    type: 'string',
    description: 'Spend type (BUDGET_PROVISIONED_CARDS_ONLY, NON_BUDGET_PROVISIONED_CARDS_ALLOWED)',
  },
  startDate: { type: 'string', description: 'Spend limit start date', optional: true },
  endDate: { type: 'string', description: 'Spend limit end date', optional: true },
  startTimeUtc: { type: 'string', description: 'Start time in UTC', optional: true },
  endTimeUtc: { type: 'string', description: 'Expiry time in UTC', optional: true },
  ownerUserIds: { type: 'array', description: 'User IDs of the spend limit owners' },
  memberUserIds: { type: 'array', description: 'User IDs of the spend limit members' },
  currentPeriodBalance: {
    type: 'json',
    description: 'Spend and rollover amounts for the current period',
    optional: true,
    properties: BREX_SPEND_LIMIT_PERIOD_BALANCE_PROPERTIES,
  },
  authorizationSettings: {
    type: 'json',
    description: BREX_SPEND_LIMIT_AUTHORIZATION_SETTINGS_DESCRIPTION,
    optional: true,
  },
  expenseVisibility: {
    type: 'string',
    description: 'Expense visibility (SHARED, PRIVATE)',
    optional: true,
  },
  authorizationVisibility: {
    type: 'string',
    description: 'Authorization visibility (PUBLIC, PRIVATE)',
    optional: true,
  },
  merchantCategoryControls: {
    type: 'json',
    description: 'Allowed and blocked merchant categories',
    optional: true,
  },
  transactionLimit: {
    type: 'json',
    description: 'Per-transaction limit',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  limitIncreaseSetting: {
    type: 'string',
    description: 'Whether members can request limit increases (ENABLED, DISABLED)',
    optional: true,
  },
  autoTransferCardsSetting: {
    type: 'string',
    description: 'Auto transfer cards setting (ENABLED, DISABLED)',
    optional: true,
  },
  autoCreateLimitCardsSetting: {
    type: 'string',
    description: 'Auto create limit cards setting (DISABLED, ALL_MEMBERS)',
    optional: true,
  },
  expensePolicyId: { type: 'string', description: 'Expense policy ID', optional: true },
  limitIncreaseRequestPolicyId: {
    type: 'string',
    description: 'Policy ID for limit increase requests',
    optional: true,
  },
  limitApprovalPolicyId: {
    type: 'string',
    description: 'Policy ID for limit increase approvals',
    optional: true,
  },
  legalEntityId: {
    type: 'string',
    description: 'Legal entity the spend limit expenses are attributed to',
    optional: true,
  },
  departmentId: {
    type: 'string',
    description: 'Department the spend limit expenses are attributed to',
    optional: true,
  },
}

export const BREX_VENDOR_OUTPUTS: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique vendor ID' },
  companyName: { type: 'string', description: 'Vendor company name', optional: true },
  email: { type: 'string', description: 'Vendor email address', optional: true },
  phone: { type: 'string', description: 'Vendor phone number', optional: true },
  paymentAccounts: {
    type: 'array',
    description:
      'Payment accounts associated with the vendor (each has details with type and payment_instrument_id)',
  },
}

const BREX_PAYMENT_TYPE_DESCRIPTION =
  'Payment type (ACH, DOMESTIC_WIRE, CHEQUE, INTERNATIONAL_WIRE, BOOK_TRANSFER, STABLECOIN)'
const BREX_TRANSFER_STATUS_DESCRIPTION =
  'Transfer status (PROCESSING, SCHEDULED, PENDING_APPROVAL, FAILED, PROCESSED)'
const BREX_CANCELLATION_REASON_DESCRIPTION =
  'Reason the transfer was canceled (USER_CANCELLED, INSUFFICIENT_FUNDS, APPROVAL_DENIED, BLOCKED_BY_POSITIVE_PAY)'

export const BREX_TRANSFER_ITEM_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique transfer ID' },
  counterparty: { type: 'json', description: 'Transfer counterparty details', optional: true },
  description: { type: 'string', description: 'Transfer description', optional: true },
  payment_type: { type: 'string', description: BREX_PAYMENT_TYPE_DESCRIPTION },
  amount: { type: 'json', description: 'Transfer amount', properties: BREX_MONEY_PROPERTIES },
  process_date: { type: 'string', description: 'Date the transfer processes', optional: true },
  originating_account: { type: 'json', description: 'Account the transfer originates from' },
  status: { type: 'string', description: BREX_TRANSFER_STATUS_DESCRIPTION },
  cancellation_reason: {
    type: 'string',
    description: BREX_CANCELLATION_REASON_DESCRIPTION,
    optional: true,
  },
  estimated_delivery_date: {
    type: 'string',
    description: 'Estimated delivery date',
    optional: true,
  },
  creator_user_id: {
    type: 'string',
    description: 'ID of the user who created the transfer',
    optional: true,
  },
  created_at: { type: 'string', description: 'Creation timestamp', optional: true },
  display_name: { type: 'string', description: 'Transfer display name', optional: true },
  external_memo: { type: 'string', description: 'External memo', optional: true },
  is_ppro_enabled: {
    type: 'boolean',
    description: 'Whether Principal Protection (PPRO) is enabled',
    optional: true,
  },
  imad: { type: 'string', description: 'IMAD of the wire', optional: true },
  omad: { type: 'string', description: 'OMAD of the wire', optional: true },
}

export const BREX_TRANSFER_OUTPUTS: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique transfer ID' },
  counterparty: { type: 'json', description: 'Transfer counterparty details', optional: true },
  description: { type: 'string', description: 'Transfer description', optional: true },
  paymentType: { type: 'string', description: BREX_PAYMENT_TYPE_DESCRIPTION },
  amount: {
    type: 'json',
    description: 'Transfer amount',
    optional: true,
    properties: BREX_MONEY_PROPERTIES,
  },
  processDate: { type: 'string', description: 'Date the transfer processes', optional: true },
  originatingAccount: {
    type: 'json',
    description: 'Account the transfer originates from',
    optional: true,
  },
  status: { type: 'string', description: BREX_TRANSFER_STATUS_DESCRIPTION },
  cancellationReason: {
    type: 'string',
    description: BREX_CANCELLATION_REASON_DESCRIPTION,
    optional: true,
  },
  estimatedDeliveryDate: {
    type: 'string',
    description: 'Estimated delivery date',
    optional: true,
  },
  creatorUserId: {
    type: 'string',
    description: 'ID of the user who created the transfer',
    optional: true,
  },
  createdAt: { type: 'string', description: 'Creation timestamp', optional: true },
  displayName: { type: 'string', description: 'Transfer display name', optional: true },
  externalMemo: { type: 'string', description: 'External memo', optional: true },
  isPproEnabled: {
    type: 'boolean',
    description: 'Whether Principal Protection (PPRO) is enabled',
    optional: true,
  },
  imad: {
    type: 'string',
    description: 'IMAD (Input Message Accountability Data) of the wire',
    optional: true,
  },
  omad: {
    type: 'string',
    description: 'OMAD (Output Message Accountability Data) of the wire',
    optional: true,
  },
}

const BREX_TRIP_STATUS_DESCRIPTION =
  'Trip status (e.g., PENDING, UPCOMING, IN_PROGRESS, COMPLETED, CANCELED, APPROVAL_REQUESTED)'

export const BREX_TRIP_ITEM_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique trip ID' },
  name: { type: 'string', description: 'Trip name', optional: true },
  status: { type: 'string', description: BREX_TRIP_STATUS_DESCRIPTION },
  booker_user_id: { type: 'string', description: 'ID of the user who booked the trip' },
  traveler: {
    type: 'json',
    description: 'Traveler (type EMPLOYEE or GUEST, name, user_id, guest_email)',
    optional: true,
  },
  version: { type: 'number', description: 'Current version of the trip' },
  created_at: { type: 'string', description: 'Creation timestamp' },
  updated_at: { type: 'string', description: 'Last update timestamp' },
  billable_at: {
    type: 'string',
    description: 'When the trip became billable',
    optional: true,
  },
  starts_at: { type: 'string', description: 'Start of the first booking', optional: true },
  ends_at: { type: 'string', description: 'End of the last booking', optional: true },
  trip_reference: {
    type: 'string',
    description: 'Trip reference number shown in the dashboard',
    optional: true,
  },
}

export const BREX_TRIP_OUTPUTS: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Unique trip ID' },
  name: { type: 'string', description: 'Trip name', optional: true },
  status: { type: 'string', description: BREX_TRIP_STATUS_DESCRIPTION },
  bookerUserId: { type: 'string', description: 'ID of the user who booked the trip' },
  traveler: {
    type: 'json',
    description: 'Traveler (type EMPLOYEE or GUEST, name, user_id, guest_email)',
    optional: true,
  },
  version: { type: 'number', description: 'Current version of the trip', optional: true },
  createdAt: { type: 'string', description: 'Creation timestamp' },
  updatedAt: { type: 'string', description: 'Last update timestamp' },
  billableAt: { type: 'string', description: 'When the trip became billable', optional: true },
  startsAt: { type: 'string', description: 'Start of the first booking', optional: true },
  endsAt: { type: 'string', description: 'End of the last booking', optional: true },
  tripReference: {
    type: 'string',
    description: 'Trip reference number shown in the dashboard',
    optional: true,
  },
}
