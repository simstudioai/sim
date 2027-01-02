import { BrexIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta, SubBlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  NO_CHANGE_OPTION,
  noChangeOptionsUnless,
  normalizeFileInput,
  toolCallArg,
  withSavedCredential,
} from '@/blocks/utils'

/** Coerces a required money-amount field to a finite number, throwing on blank/non-numeric input rather than silently sending 0 or NaN to Brex. */
function toRequiredAmount(value: unknown, fieldLabel: string): number {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    throw new Error(`${fieldLabel} must be a valid number`)
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`${fieldLabel} must be a valid number`)
  }
  return parsed
}

/** Coerces an optional numeric field to a finite number, throwing on non-numeric input instead of silently forwarding NaN. Preserves explicit 0. */
function toOptionalFiniteNumber(value: unknown, fieldLabel: string): number | undefined {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(`${fieldLabel} must be a valid number`)
  }
  return parsed
}

/** Normalizes a boolean field that may arrive as a string (e.g. from a dynamic <Block.output> reference) instead of an actual boolean. */
function toOptionalBoolean(value: unknown): boolean | undefined {
  if (value == null) return undefined
  if (typeof value === 'boolean') return value
  return String(value).toLowerCase() === 'true'
}

/** Card spend-control fields shared by Create Card (CARD limit) and Update Card, coerced for the tool. */
function cardSpendControls(params: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  const spendLimitAmount = toOptionalFiniteNumber(params.spendLimitAmount, 'Spend limit amount')
  if (spendLimitAmount !== undefined) result.spendLimitAmount = spendLimitAmount
  for (const field of [
    'currency',
    'spendDuration',
    'lockAfterDate',
    'allowedMerchants',
    'blockedMerchants',
  ] as const) {
    if (params[field]) result[field] = params[field]
  }
  return result
}

/**
 * Create Card spend-control params. The executor passes every serialized field to the tool, so on
 * the canvas a value left in one of these advanced fields is cleared unless the card is
 * CARD-limited; a model's args are kept so the tool can reject them.
 */
const CREATE_CARD_SPEND_CONTROL_FIELDS = [
  'spendLimitAmount',
  'currency',
  'spendDuration',
  'lockAfterDate',
  'allowedMerchants',
  'blockedMerchants',
  'parentBudgetId',
  'policyId',
] as const

const PAGINATED_OPERATIONS = new Set([
  'list_expenses',
  'list_card_transactions',
  'list_cash_transactions',
  'list_cash_accounts',
  'list_card_statements',
  'list_cash_statements',
  'list_users',
  'list_departments',
  'list_locations',
  'list_titles',
  'list_cards',
  'list_budgets',
  'list_spend_limits',
  'list_vendors',
  'list_transfers',
  'list_cost_centers',
  'list_legal_entities',
  'list_trips',
])

/**
 * Card spend controls: every Update Card field, and on Create Card only for a
 * CARD-limited (vendor) card, since Brex rejects spend controls on a USER-limited card.
 */
const CARD_SPEND_CONTROL_CONDITION: SubBlockConfig['condition'] = (
  values?: Record<string, unknown>
) =>
  values?.operation === 'update_card'
    ? { field: 'operation', value: 'update_card' }
    : { field: 'cardLimitType', value: 'CARD', and: { field: 'operation', value: 'create_card' } }

const CARD_CHANGE_REASON_OPTIONS = [
  { label: 'Other', id: 'OTHER' },
  { label: 'Card lost', id: 'CARD_LOST' },
  { label: 'Card damaged', id: 'CARD_DAMAGED' },
  { label: 'Card not received', id: 'CARD_NOT_RECEIVED' },
  { label: 'Fraud', id: 'FRAUD' },
  { label: 'Physical card not needed', id: 'DO_NOT_NEED_PHYSICAL_CARD' },
  { label: 'Virtual card not needed', id: 'DO_NOT_NEED_VIRTUAL_CARD' },
]

/**
 * Canonical basic/advanced pair for the receipt file, shared by the two receipt
 * card sentences below. Listing both members is what keeps the sentence working
 * for an advanced-mode user, who has only the file-reference field filled.
 */
const RECEIPT_FILE_FIELD = ['uploadReceiptFile', 'receiptFileReference'] as const

export const BrexBlock: BlockConfig = {
  type: 'brex',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'brex_v2' },
  name: 'Brex',
  description: 'Manage expenses, cards, receipts, transactions, budgets, and team data in Brex',
  authMode: AuthMode.ApiKey,
  longDescription:
    'List and update expenses, upload and match receipts, view card and cash transactions, accounts, and statements, issue, update, lock, and terminate cards, invite and update users, create and update budgets and spend limits, manage vendors and transfers, and look up team data and travel trips.',
  docsLink: 'https://docs.sim.ai/integrations/brex',
  category: 'tools',
  integrationType: IntegrationType.Commerce,
  bgColor: '#15191E',
  icon: BrexIcon,
  canvasPresentation: {
    defaultTitle: 'Brex',
    sentences: {
      byOperation: {
        list_expenses: [
          'List expenses',
          { text: ', for users', field: 'userIds' },
          { text: ', with status', field: 'statuses' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_expense: [{ text: 'Fetch expense', field: 'expenseId', core: true }],
        update_expense: [
          { text: 'Set the memo of expense', field: 'expenseId', core: true },
          { text: 'to', field: 'memo' },
        ],
        upload_receipt: [
          { text: 'Attach receipt', field: RECEIPT_FILE_FIELD, core: true },
          { text: 'to expense', field: 'expenseId', core: true },
        ],
        match_receipt: [
          {
            text: 'Match receipt',
            field: RECEIPT_FILE_FIELD,
            after: 'to an existing expense',
            core: true,
          },
        ],
        list_card_transactions: [
          'List card transactions',
          { text: ', for users', field: 'userIds' },
          { text: ', posted after', field: 'postedAtStart' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_cash_transactions: [
          { text: 'List transactions in cash account', field: 'accountId', core: true },
          { text: ', posted after', field: 'postedAtStart' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_card_accounts: ['List all card accounts'],
        list_cash_accounts: [
          'List cash accounts',
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_cash_account: [
          {
            text: 'Fetch cash account',
            field: 'accountId',
            core: true,
          },
        ],
        list_card_statements: [
          'List card statements',
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_cash_statements: [
          { text: 'List statements for cash account', field: 'accountId', core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_users: [
          'List users',
          { text: ', with email', field: 'email' },
          { text: ', matching', field: 'userName' },
          { text: ', with status', field: 'userStatuses' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_user: [{ text: 'Fetch user', field: 'userId', core: true }],
        get_current_user: ['Fetch the authenticated user'],
        list_departments: [
          'List departments',
          { text: ', named', field: 'name' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_locations: [
          'List locations',
          { text: ', named', field: 'name' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_titles: [
          'List job titles',
          { text: ', named', field: 'name' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_cards: [
          'List cards',
          { text: ', owned by', field: 'userId' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_company: ['Fetch company details'],
        list_budgets: ['List budgets', { text: ', up to', field: 'limit', after: 'results' }],
        get_budget: [{ text: 'Fetch budget', field: 'budgetId', core: true }],
        create_budget: [
          { text: 'Create budget', field: 'resourceName', core: true },
          { text: ', capped at', field: 'amount' },
          { text: ', with a', field: 'periodRecurrenceType', after: 'period' },
        ],
        archive_budget: [{ text: 'Archive budget', field: 'budgetId', core: true }],
        list_spend_limits: [
          'List spend limits',
          { text: ', for members', field: 'memberUserIds' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_spend_limit: [{ text: 'Fetch spend limit', field: 'spendLimitId', core: true }],
        create_spend_limit: [
          { text: 'Create spend limit', field: 'resourceName', core: true },
          { text: ', capped at', field: 'baseLimitAmount' },
          { text: ', for members', field: 'spendLimitMemberUserIds' },
        ],
        list_vendors: [
          'List vendors',
          { text: ', named', field: 'name' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_vendor: [{ text: 'Fetch vendor', field: 'vendorId', core: true }],
        create_vendor: [
          { text: 'Create vendor', field: 'companyName', core: true },
          { text: ', with email', field: 'vendorEmail' },
        ],
        update_vendor: [
          { text: 'Update vendor', field: 'vendorId', core: true },
          { text: ', renaming it to', field: 'companyName' },
          { text: ', with email', field: 'vendorEmail' },
        ],
        list_transfers: ['List transfers', { text: ', up to', field: 'limit', after: 'results' }],
        get_transfer: [{ text: 'Fetch transfer', field: 'transferId', core: true }],
        create_transfer: [
          { text: 'Transfer', field: 'amount', core: true },
          { text: 'from cash account', field: 'accountId' },
          { text: 'to vendor instrument', field: 'vendorPaymentInstrumentId', core: true },
        ],
        delete_vendor: [{ text: 'Delete vendor', field: 'vendorId', core: true }],
        update_budget: [
          { text: 'Update budget', field: 'budgetId', core: true },
          { text: ', capped at', field: 'amount' },
        ],
        update_spend_limit: [
          { text: 'Update spend limit', field: 'spendLimitId', core: true },
          { text: ', capped at', field: 'baseLimitAmount' },
        ],
        archive_spend_limit: [{ text: 'Archive spend limit', field: 'spendLimitId', core: true }],
        get_card: [{ text: 'Fetch card', field: 'cardId', core: true }],
        create_card: [
          { text: 'Issue card', field: 'cardName', core: true },
          { text: 'to user', field: 'userId', core: true },
          { text: ', limited to', field: 'spendLimitAmount' },
        ],
        update_card: [
          { text: 'Update card', field: 'cardId', core: true },
          { text: ', limited to', field: 'spendLimitAmount' },
        ],
        lock_card: [
          { text: 'Lock card', field: 'cardId', core: true },
          { text: ', because', field: 'cardChangeReason' },
        ],
        unlock_card: [{ text: 'Unlock card', field: 'cardId', core: true }],
        terminate_card: [
          { text: 'Terminate card', field: 'cardId', core: true },
          { text: ', because', field: 'cardChangeReason' },
        ],
        invite_user: [
          { text: 'Invite', field: 'inviteEmail', core: true },
          { text: 'as', field: 'roleName' },
        ],
        update_user: [
          { text: 'Update user', field: 'userId', core: true },
          { text: ', setting status to', field: 'userStatus' },
        ],
        list_cost_centers: [
          'List cost centers',
          { text: ', named', field: 'name' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_legal_entities: [
          'List legal entities',
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_trips: [
          'List trips',
          { text: ', updated after', field: 'lastUpdatedAfter' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_trip: [{ text: 'Fetch trip', field: 'tripId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        // Expenses
        { label: 'List Expenses', id: 'list_expenses' },
        { label: 'Get Expense', id: 'get_expense' },
        { label: 'Update Expense Memo', id: 'update_expense' },
        { label: 'Upload Receipt', id: 'upload_receipt' },
        { label: 'Match Receipt', id: 'match_receipt' },
        // Transactions & accounts
        { label: 'List Card Transactions', id: 'list_card_transactions' },
        { label: 'List Cash Transactions', id: 'list_cash_transactions' },
        { label: 'List Card Accounts', id: 'list_card_accounts' },
        { label: 'List Cash Accounts', id: 'list_cash_accounts' },
        { label: 'Get Cash Account', id: 'get_cash_account' },
        { label: 'List Card Statements', id: 'list_card_statements' },
        { label: 'List Cash Statements', id: 'list_cash_statements' },
        // Team
        { label: 'List Users', id: 'list_users' },
        { label: 'Get User', id: 'get_user' },
        { label: 'Get Current User', id: 'get_current_user' },
        { label: 'Invite User', id: 'invite_user' },
        { label: 'Update User', id: 'update_user' },
        { label: 'List Departments', id: 'list_departments' },
        { label: 'List Locations', id: 'list_locations' },
        { label: 'List Titles', id: 'list_titles' },
        { label: 'List Cost Centers', id: 'list_cost_centers' },
        { label: 'List Legal Entities', id: 'list_legal_entities' },
        { label: 'Get Company', id: 'get_company' },
        // Cards
        { label: 'List Cards', id: 'list_cards' },
        { label: 'Get Card', id: 'get_card' },
        { label: 'Create Card', id: 'create_card' },
        { label: 'Update Card', id: 'update_card' },
        { label: 'Lock Card', id: 'lock_card' },
        { label: 'Unlock Card', id: 'unlock_card' },
        { label: 'Terminate Card', id: 'terminate_card' },
        // Budgets
        { label: 'List Budgets', id: 'list_budgets' },
        { label: 'Get Budget', id: 'get_budget' },
        { label: 'Create Budget', id: 'create_budget' },
        { label: 'Update Budget', id: 'update_budget' },
        { label: 'Archive Budget', id: 'archive_budget' },
        { label: 'List Spend Limits', id: 'list_spend_limits' },
        { label: 'Get Spend Limit', id: 'get_spend_limit' },
        { label: 'Create Spend Limit', id: 'create_spend_limit' },
        { label: 'Update Spend Limit', id: 'update_spend_limit' },
        { label: 'Archive Spend Limit', id: 'archive_spend_limit' },
        // Payments
        { label: 'List Vendors', id: 'list_vendors' },
        { label: 'Get Vendor', id: 'get_vendor' },
        { label: 'Create Vendor', id: 'create_vendor' },
        { label: 'Update Vendor', id: 'update_vendor' },
        { label: 'Delete Vendor', id: 'delete_vendor' },
        { label: 'List Transfers', id: 'list_transfers' },
        { label: 'Get Transfer', id: 'get_transfer' },
        { label: 'Create Transfer', id: 'create_transfer' },
        // Travel
        { label: 'List Trips', id: 'list_trips' },
        { label: 'Get Trip', id: 'get_trip' },
      ],
      value: () => 'list_expenses',
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      password: true,
      placeholder: 'Enter your Brex user token',
      required: true,
    },
    {
      id: 'expenseId',
      title: 'Expense ID',
      type: 'short-input',
      placeholder: 'ID of the expense',
      condition: {
        field: 'operation',
        value: ['get_expense', 'update_expense', 'upload_receipt'],
      },
      required: {
        field: 'operation',
        value: ['get_expense', 'update_expense', 'upload_receipt'],
      },
    },
    {
      id: 'memo',
      title: 'Memo',
      type: 'long-input',
      placeholder: 'New memo for the expense',
      condition: { field: 'operation', value: 'update_expense' },
      required: { field: 'operation', value: 'update_expense' },
    },
    {
      id: 'uploadReceiptFile',
      title: 'Receipt File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload receipt file',
      mode: 'basic',
      multiple: false,
      condition: { field: 'operation', value: ['upload_receipt', 'match_receipt'] },
      required: { field: 'operation', value: ['upload_receipt', 'match_receipt'] },
    },
    {
      id: 'receiptFileReference',
      title: 'Receipt File',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference a file from a previous block',
      mode: 'advanced',
      condition: { field: 'operation', value: ['upload_receipt', 'match_receipt'] },
      required: { field: 'operation', value: ['upload_receipt', 'match_receipt'] },
    },
    {
      id: 'receiptName',
      title: 'Receipt Name',
      type: 'short-input',
      placeholder: 'Receipt file name with extension (defaults to the uploaded file name)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['upload_receipt', 'match_receipt'] },
    },
    {
      id: 'accountId',
      title: 'Cash Account ID',
      type: 'short-input',
      placeholder: 'ID of the cash account (Get Cash Account defaults to primary)',
      condition: {
        field: 'operation',
        value: [
          'list_cash_transactions',
          'list_cash_statements',
          'get_cash_account',
          'create_transfer',
        ],
      },
      required: {
        field: 'operation',
        value: ['list_cash_transactions', 'list_cash_statements', 'create_transfer'],
      },
    },
    {
      id: 'userId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'ID of the user (card owner for Create Card, optional filter for List Cards)',
      condition: {
        field: 'operation',
        value: ['get_user', 'update_user', 'list_cards', 'create_card'],
      },
      required: { field: 'operation', value: ['get_user', 'update_user', 'create_card'] },
    },
    {
      id: 'cardId',
      title: 'Card ID',
      type: 'short-input',
      placeholder: 'ID of the card',
      condition: {
        field: 'operation',
        value: ['get_card', 'update_card', 'lock_card', 'unlock_card', 'terminate_card'],
      },
      required: {
        field: 'operation',
        value: ['get_card', 'update_card', 'lock_card', 'unlock_card', 'terminate_card'],
      },
    },
    {
      id: 'budgetId',
      title: 'Budget ID',
      type: 'short-input',
      placeholder: 'ID of the budget',
      condition: { field: 'operation', value: ['get_budget', 'update_budget', 'archive_budget'] },
      required: { field: 'operation', value: ['get_budget', 'update_budget', 'archive_budget'] },
    },
    {
      id: 'spendLimitId',
      title: 'Spend Limit ID',
      type: 'short-input',
      placeholder: 'ID of the spend limit',
      condition: {
        field: 'operation',
        value: ['get_spend_limit', 'update_spend_limit', 'archive_spend_limit'],
      },
      required: {
        field: 'operation',
        value: ['get_spend_limit', 'update_spend_limit', 'archive_spend_limit'],
      },
    },
    {
      id: 'vendorId',
      title: 'Vendor ID',
      type: 'short-input',
      placeholder: 'ID of the vendor',
      condition: { field: 'operation', value: ['get_vendor', 'update_vendor', 'delete_vendor'] },
      required: { field: 'operation', value: ['get_vendor', 'update_vendor', 'delete_vendor'] },
    },
    {
      id: 'transferId',
      title: 'Transfer ID',
      type: 'short-input',
      placeholder: 'ID of the transfer',
      condition: { field: 'operation', value: 'get_transfer' },
      required: { field: 'operation', value: 'get_transfer' },
    },
    {
      id: 'tripId',
      title: 'Trip ID',
      type: 'short-input',
      placeholder: 'ID of the trip',
      condition: { field: 'operation', value: 'get_trip' },
      required: { field: 'operation', value: 'get_trip' },
    },
    {
      id: 'cardName',
      title: 'Card Name',
      type: 'short-input',
      placeholder: 'Name for the card (e.g., AWS)',
      condition: { field: 'operation', value: 'create_card' },
      required: { field: 'operation', value: 'create_card' },
    },
    {
      id: 'cardType',
      title: 'Card Type',
      type: 'dropdown',
      options: [
        { label: 'Virtual', id: 'VIRTUAL' },
        { label: 'Physical', id: 'PHYSICAL' },
      ],
      condition: { field: 'operation', value: 'create_card' },
      required: { field: 'operation', value: 'create_card' },
    },
    {
      id: 'cardLimitType',
      title: 'Limit Type',
      type: 'dropdown',
      options: [
        { label: 'Card limit (vendor card, virtual only)', id: 'CARD' },
        { label: "User limit (shares the owner's limit)", id: 'USER' },
      ],
      condition: { field: 'operation', value: 'create_card' },
      required: { field: 'operation', value: 'create_card' },
    },
    {
      id: 'spendLimitAmount',
      title: 'Spend Limit Amount',
      type: 'short-input',
      placeholder: 'Card spend limit in the smallest unit of the currency (e.g., cents for USD)',
      condition: CARD_SPEND_CONTROL_CONDITION,
      required: {
        field: 'operation',
        value: 'create_card',
        and: { field: 'cardLimitType', value: 'CARD' },
      },
    },
    {
      id: 'spendDuration',
      title: 'Spend Limit Resets',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_card'],
        [
          { label: 'Monthly', id: 'MONTHLY' },
          { label: 'Quarterly', id: 'QUARTERLY' },
          { label: 'Yearly', id: 'YEARLY' },
          { label: 'One-time', id: 'ONE_TIME' },
        ]
      ),
      condition: CARD_SPEND_CONTROL_CONDITION,
      required: {
        field: 'operation',
        value: 'create_card',
        and: { field: 'cardLimitType', value: 'CARD' },
      },
    },
    {
      id: 'lockAfterDate',
      title: 'Lock After Date',
      type: 'short-input',
      placeholder: 'Date after which the card locks (YYYY-MM-DD, UTC)',
      mode: 'advanced',
      condition: CARD_SPEND_CONTROL_CONDITION,
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt:
          'Generate a date in YYYY-MM-DD format based on the description.\n\nReturn ONLY the date string - no explanations, no extra text.',
        placeholder: 'Describe the date (e.g., "end of next month")...',
      },
    },
    {
      id: 'allowedMerchants',
      title: 'Allowed Merchants',
      type: 'short-input',
      placeholder: 'Comma-separated merchant names the card may be used at (e.g., Github, AWS)',
      mode: 'advanced',
      condition: CARD_SPEND_CONTROL_CONDITION,
    },
    {
      id: 'blockedMerchants',
      title: 'Blocked Merchants',
      type: 'short-input',
      placeholder: 'Comma-separated merchant names the card is blocked at',
      mode: 'advanced',
      condition: CARD_SPEND_CONTROL_CONDITION,
    },
    {
      id: 'policyId',
      title: 'Expense Policy ID',
      type: 'short-input',
      placeholder: 'ID of the expense policy for the card',
      mode: 'advanced',
      condition: {
        field: 'cardLimitType',
        value: 'CARD',
        and: { field: 'operation', value: 'create_card' },
      },
    },
    {
      id: 'mailingAddress',
      title: 'Mailing Address',
      type: 'long-input',
      placeholder:
        '{"line1": "123 Main St", "city": "San Francisco", "state": "CA", "country": "US", "postal_code": "94105"}',
      condition: {
        field: 'cardType',
        value: 'PHYSICAL',
        and: { field: 'operation', value: 'create_card' },
      },
      required: {
        field: 'cardType',
        value: 'PHYSICAL',
        and: { field: 'operation', value: 'create_card' },
      },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON shipping address for a Brex physical card with the keys line1, line2, city, state, country (two-letter code), postal_code, and phone_number, based on the description. Omit keys that are not known.\n\nReturn ONLY the JSON object - no explanations, no extra text.',
        placeholder: 'Describe the shipping address...',
      },
    },
    {
      id: 'cardChangeReason',
      title: 'Reason',
      type: 'dropdown',
      options: CARD_CHANGE_REASON_OPTIONS,
      condition: { field: 'operation', value: ['lock_card', 'terminate_card'] },
      required: { field: 'operation', value: ['lock_card', 'terminate_card'] },
    },
    {
      id: 'firstName',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'First name of the user',
      condition: { field: 'operation', value: 'invite_user' },
      required: { field: 'operation', value: 'invite_user' },
    },
    {
      id: 'lastName',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Last name of the user',
      condition: { field: 'operation', value: 'invite_user' },
      required: { field: 'operation', value: 'invite_user' },
    },
    {
      id: 'inviteEmail',
      title: 'Email',
      type: 'short-input',
      placeholder: 'Email address to send the invitation to',
      condition: { field: 'operation', value: 'invite_user' },
      required: { field: 'operation', value: 'invite_user' },
    },
    {
      id: 'userStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        NO_CHANGE_OPTION,
        { label: 'Active (unsuspend)', id: 'ACTIVE' },
        { label: 'Disabled (suspend)', id: 'DISABLED' },
        { label: 'Archived', id: 'ARCHIVED' },
        { label: 'Inactive (restore from archive)', id: 'INACTIVE' },
        { label: 'Deleted', id: 'DELETED' },
      ],
      condition: { field: 'operation', value: 'update_user' },
    },
    {
      id: 'roleName',
      title: 'Role',
      type: 'short-input',
      placeholder: 'Role as shown in Brex (e.g., Employee, Bookkeeper, Card admin)',
      condition: { field: 'operation', value: ['invite_user', 'update_user'] },
    },
    {
      id: 'managerId',
      title: 'Manager ID',
      type: 'short-input',
      placeholder: "User ID of the user's manager",
      mode: 'advanced',
      condition: { field: 'operation', value: ['invite_user', 'update_user'] },
    },
    {
      id: 'departmentId',
      title: 'Department ID',
      type: 'short-input',
      placeholder: 'ID of the department',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['invite_user', 'update_user', 'create_spend_limit', 'update_spend_limit'],
      },
    },
    {
      id: 'locationId',
      title: 'Location ID',
      type: 'short-input',
      placeholder: 'ID of the location',
      mode: 'advanced',
      condition: { field: 'operation', value: ['invite_user', 'update_user'] },
    },
    {
      id: 'titleId',
      title: 'Title ID',
      type: 'short-input',
      placeholder: 'ID of the job title',
      mode: 'advanced',
      condition: { field: 'operation', value: ['invite_user', 'update_user'] },
    },
    {
      id: 'costCenterId',
      title: 'Cost Center ID',
      type: 'short-input',
      placeholder: 'ID of the cost center',
      mode: 'advanced',
      condition: { field: 'operation', value: ['invite_user', 'update_user'] },
    },
    {
      id: 'legalEntityId',
      title: 'Legal Entity ID',
      type: 'short-input',
      placeholder: 'ID of the legal entity (defaults to the account default)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['invite_user', 'update_user', 'create_spend_limit', 'update_spend_limit'],
      },
    },
    {
      id: 'metadata',
      title: 'Metadata',
      type: 'long-input',
      placeholder: '{"team": "platform"}',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_card', 'update_card', 'invite_user', 'update_user'],
      },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a flat JSON object of string key-value pairs to store as Brex metadata, based on the description. Do not include personal or sensitive information.\n\nReturn ONLY the JSON object - no explanations, no extra text.',
        placeholder: 'Describe the metadata to store...',
      },
    },
    {
      id: 'companyName',
      title: 'Company Name',
      type: 'short-input',
      placeholder: 'Name for the vendor (must be unique)',
      condition: { field: 'operation', value: ['create_vendor', 'update_vendor'] },
      required: { field: 'operation', value: 'create_vendor' },
    },
    {
      id: 'vendorEmail',
      title: 'Email',
      type: 'short-input',
      placeholder: 'Email address for the vendor',
      condition: { field: 'operation', value: ['create_vendor', 'update_vendor'] },
    },
    {
      id: 'vendorPhone',
      title: 'Phone',
      type: 'short-input',
      placeholder: 'Phone number for the vendor',
      condition: { field: 'operation', value: ['create_vendor', 'update_vendor'] },
    },
    {
      id: 'beneficiaryName',
      title: 'Beneficiary Name',
      type: 'short-input',
      placeholder: 'Beneficiary name for the vendor',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_vendor' },
    },
    {
      id: 'vendorPaymentAccounts',
      title: 'Payment Accounts',
      type: 'long-input',
      placeholder:
        '[{"details": {"type": "ACH", "routing_number": "...", "account_number": "...", "account_type": "CHECKING", "account_class": "BUSINESS"}}]',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_vendor', 'update_vendor'] },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Brex vendor payment accounts based on the description. Each entry is {"details": {...}} where details.type is one of:\n- ACH: routing_number, account_number, account_type (CHECKING or SAVING), account_class (BUSINESS or PERSONAL), optional beneficiary_name\n- DOMESTIC_WIRE: routing_number, account_number, address {line1, line2, city, state, country, postal_code}, optional beneficiary_name\n- CHEQUE: mailing_address {line1, line2, city, state, country, postal_code}, recipient_name, optional beneficiary_name\n\nReturn ONLY the JSON array - no explanations, no extra text.',
        placeholder: 'Describe the bank account or mailing address...',
      },
    },
    {
      id: 'vendorPaymentInstrumentId',
      title: 'Vendor Payment Instrument ID',
      type: 'short-input',
      placeholder:
        "ID of the vendor's payment instrument to pay (from the vendor's payment accounts)",
      condition: { field: 'operation', value: 'create_transfer' },
      required: { field: 'operation', value: 'create_transfer' },
    },
    {
      id: 'amount',
      title: 'Amount',
      type: 'short-input',
      placeholder: 'Amount in the smallest unit of the currency (e.g., cents for USD)',
      condition: {
        field: 'operation',
        value: ['create_transfer', 'create_budget', 'update_budget'],
      },
      required: { field: 'operation', value: ['create_transfer', 'create_budget'] },
    },
    {
      id: 'currency',
      title: 'Currency',
      type: 'short-input',
      placeholder: 'ISO 4217 currency code (defaults to USD)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'create_transfer',
          'create_budget',
          'update_budget',
          'create_spend_limit',
          'update_spend_limit',
          'create_card',
          'update_card',
        ],
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Description of the transfer, budget, spend limit, or card change',
      condition: {
        field: 'operation',
        value: [
          'create_transfer',
          'create_budget',
          'update_budget',
          'create_spend_limit',
          'update_spend_limit',
          'lock_card',
          'terminate_card',
        ],
      },
      required: { field: 'operation', value: ['create_transfer', 'create_budget'] },
    },
    {
      id: 'externalMemo',
      title: 'External Memo',
      type: 'short-input',
      placeholder: 'Memo shown to the recipient (max 90 chars for ACH/Wire, 40 for Cheque)',
      condition: { field: 'operation', value: 'create_transfer' },
      required: { field: 'operation', value: 'create_transfer' },
    },
    {
      id: 'approvalType',
      title: 'Approval Type',
      type: 'dropdown',
      options: [{ label: 'Manual approval required', id: 'MANUAL' }],
      placeholder: 'Default policy applies if left blank',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_transfer' },
    },
    {
      id: 'isPproEnabled',
      title: 'Enable Principal Protection (PPRO)',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_transfer' },
    },
    {
      id: 'resourceName',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Name for the budget or spend limit',
      condition: {
        field: 'operation',
        value: ['create_budget', 'update_budget', 'create_spend_limit', 'update_spend_limit'],
      },
      required: { field: 'operation', value: ['create_budget', 'create_spend_limit'] },
    },
    {
      id: 'parentBudgetId',
      title: 'Parent Budget ID',
      type: 'short-input',
      placeholder: 'ID of the parent budget',
      condition: (values?: Record<string, unknown>) =>
        values?.operation === 'create_card'
          ? {
              field: 'cardLimitType',
              value: 'CARD',
              and: { field: 'operation', value: 'create_card' },
            }
          : {
              field: 'operation',
              value: ['create_budget', 'update_budget', 'create_spend_limit'],
            },
      required: { field: 'operation', value: 'create_budget' },
    },
    {
      id: 'periodRecurrenceType',
      title: 'Period Recurrence',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_budget'],
        [
          { label: 'Weekly', id: 'WEEKLY' },
          { label: 'Monthly', id: 'MONTHLY' },
          { label: 'Quarterly', id: 'QUARTERLY' },
          { label: 'Yearly', id: 'YEARLY' },
          { label: 'One-time', id: 'ONE_TIME' },
        ]
      ),
      condition: { field: 'operation', value: ['create_budget', 'update_budget'] },
      required: { field: 'operation', value: 'create_budget' },
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'Date the budget/spend limit should start counting (YYYY-MM-DD)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_budget', 'update_budget', 'create_spend_limit', 'update_spend_limit'],
      },
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'Date the budget/spend limit should stop counting (YYYY-MM-DD)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_budget', 'update_budget', 'create_spend_limit', 'update_spend_limit'],
      },
    },
    {
      id: 'ownerUserIds',
      title: 'Owner User IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs of the budget/spend limit owners',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_budget', 'update_budget', 'create_spend_limit', 'update_spend_limit'],
      },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex user IDs to set as owners based on the description.\n\nReturn ONLY the comma-separated user IDs - no explanations, no extra text.',
        placeholder: 'Describe which users should own this budget/spend limit...',
      },
    },
    {
      id: 'spendLimitPeriodRecurrenceType',
      title: 'Period Recurrence',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Per week', id: 'PER_WEEK' },
          { label: 'Per month', id: 'PER_MONTH' },
          { label: 'Per quarter', id: 'PER_QUARTER' },
          { label: 'Per year', id: 'PER_YEAR' },
          { label: 'One-time', id: 'ONE_TIME' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'spendType',
      title: 'Spend Type',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Budget-provisioned cards only', id: 'BUDGET_PROVISIONED_CARDS_ONLY' },
          {
            label: 'Non-budget-provisioned cards allowed',
            id: 'NON_BUDGET_PROVISIONED_CARDS_ALLOWED',
          },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'expenseVisibility',
      title: 'Expense Visibility',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Shared with all members', id: 'SHARED' },
          { label: 'Private', id: 'PRIVATE' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'authorizationVisibility',
      title: 'Authorization Visibility',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Public to all members', id: 'PUBLIC' },
          { label: 'Private to controllers/owners', id: 'PRIVATE' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'limitIncreaseSetting',
      title: 'Limit Increase Requests',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Enabled', id: 'ENABLED' },
          { label: 'Disabled', id: 'DISABLED' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'autoTransferCardsSetting',
      title: 'Auto Transfer Cards',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Disabled', id: 'DISABLED' },
          { label: 'Enabled', id: 'ENABLED' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'autoCreateLimitCardsSetting',
      title: 'Auto Create Limit Cards',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Disabled', id: 'DISABLED' },
          { label: 'All members', id: 'ALL_MEMBERS' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'expensePolicyId',
      title: 'Expense Policy ID',
      type: 'short-input',
      placeholder: 'ID of the expense policy for this spend limit',
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'baseLimitAmount',
      title: 'Base Limit Amount',
      type: 'short-input',
      placeholder: 'Base limit amount in the smallest unit of the currency (e.g., cents for USD)',
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'authorizationType',
      title: 'Authorization Type',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Hard (declines over available balance)', id: 'HARD' },
          { label: 'Soft', id: 'SOFT' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'rolloverRefreshRate',
      title: 'Rollover Refresh Rate',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['create_spend_limit'],
        [
          { label: 'Off', id: 'OFF' },
          { label: 'Never', id: 'NEVER' },
          { label: 'Per month', id: 'PER_MONTH' },
          { label: 'Per quarter', id: 'PER_QUARTER' },
          { label: 'Per year', id: 'PER_YEAR' },
        ]
      ),
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      required: { field: 'operation', value: 'create_spend_limit' },
    },
    {
      id: 'limitBufferPercentage',
      title: 'Limit Buffer Percentage',
      type: 'short-input',
      placeholder: 'Flexible buffer on the limit as a whole-number percentage from 0 to 100',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
    },
    {
      id: 'transactionLimitAmount',
      title: 'Transaction Limit Amount',
      type: 'short-input',
      placeholder: 'Per-transaction limit in the smallest unit of the currency',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
    },
    {
      id: 'spendLimitMemberUserIds',
      title: 'Member User IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs of the spend limit members',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_spend_limit', 'update_spend_limit'] },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex user IDs to set as spend limit members based on the description.\n\nReturn ONLY the comma-separated user IDs - no explanations, no extra text.',
        placeholder: 'Describe which users should be members of this spend limit...',
      },
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'Look up one user by exact email (cannot be combined with other filters)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_users' },
    },
    {
      id: 'userName',
      title: 'Name Filter',
      type: 'short-input',
      placeholder: 'Filter users by name',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_users' },
    },
    {
      id: 'name',
      title: 'Name Filter',
      type: 'short-input',
      placeholder: 'Filter results by name',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'list_departments',
          'list_locations',
          'list_titles',
          'list_cost_centers',
          'list_vendors',
        ],
      },
    },
    {
      id: 'userStatuses',
      title: 'User Statuses',
      type: 'short-input',
      placeholder: 'e.g., ACTIVE, INVITED (comma-separated)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_users' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex user statuses to filter by.\n\nValid statuses: INVITED, ACTIVE, DISABLED, PENDING_ACTIVATION, INACTIVE, ARCHIVED\n\nExamples:\n- "active users" -> ACTIVE\n- "suspended users" -> DISABLED\n- "people who have not accepted their invite" -> INVITED\n\nReturn ONLY the comma-separated status values - no explanations, no extra text.',
        placeholder: 'Describe which user statuses to include...',
      },
    },
    {
      id: 'departmentIds',
      title: 'Department IDs',
      type: 'short-input',
      placeholder: 'Comma-separated department IDs to filter by',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_users' },
    },
    {
      id: 'locationIds',
      title: 'Location IDs',
      type: 'short-input',
      placeholder: 'Comma-separated location IDs to filter by',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_users' },
    },
    {
      id: 'managerIds',
      title: 'Manager IDs',
      type: 'short-input',
      placeholder: 'Comma-separated manager user IDs to filter by',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_users' },
    },
    {
      id: 'userIds',
      title: 'User IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs to filter by',
      mode: 'advanced',
      condition: { field: 'operation', value: ['list_expenses', 'list_card_transactions'] },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex user IDs to filter by based on the description.\n\nReturn ONLY the comma-separated user IDs - no explanations, no extra text.',
        placeholder: 'Describe which users to include...',
      },
    },
    {
      id: 'statuses',
      title: 'Expense Statuses',
      type: 'short-input',
      placeholder: 'e.g., APPROVED, SETTLED (comma-separated)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex expense statuses to filter by.\n\nValid statuses: DRAFT, SUBMITTED, APPROVED, OUT_OF_POLICY, VOID, CANCELED, SPLIT, SETTLED\n\nExamples:\n- "only settled expenses" -> SETTLED\n- "approved or settled" -> APPROVED,SETTLED\n- "expenses awaiting review" -> DRAFT,SUBMITTED\n\nReturn ONLY the comma-separated status values - no explanations, no extra text.',
        placeholder: 'Describe which expense statuses to include...',
      },
    },
    {
      id: 'paymentStatuses',
      title: 'Payment Statuses',
      type: 'short-input',
      placeholder: 'e.g., CLEARED, REFUNDED (comma-separated)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex expense payment statuses to filter by.\n\nValid statuses: NOT_STARTED, PROCESSING, CANCELED, DECLINED, CLEARED, REFUNDING, REFUNDED, CASH_ADVANCE, CREDITED, AWAITING_PAYMENT, SCHEDULED, HELD\n\nExamples:\n- "only cleared payments" -> CLEARED\n- "refunded or refunding" -> REFUNDED,REFUNDING\n\nReturn ONLY the comma-separated status values - no explanations, no extra text.',
        placeholder: 'Describe which payment statuses to include...',
      },
    },
    {
      id: 'budgetIds',
      title: 'Budget IDs',
      type: 'short-input',
      placeholder: 'Comma-separated budget IDs to filter by',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
    },
    {
      id: 'expenseTypes',
      title: 'Expense Types',
      type: 'short-input',
      placeholder: 'e.g., CARD, REIMBURSEMENT (comma-separated)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex expense types to filter by.\n\nValid types: CARD, BILLPAY, REIMBURSEMENT, CLAWBACK, UNSET\n\nExamples:\n- "card spend" -> CARD\n- "reimbursements and bill payments" -> REIMBURSEMENT,BILLPAY\n\nReturn ONLY the comma-separated type values - no explanations, no extra text.',
        placeholder: 'Describe which expense types to include...',
      },
    },
    {
      id: 'complianceStatuses',
      title: 'Compliance Statuses',
      type: 'short-input',
      placeholder: 'e.g., DUE, OVERDUE (comma-separated)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex documentation compliance statuses to filter by.\n\nValid statuses: DUE, OVERDUE, COMPLETED\n\nExamples:\n- "expenses missing receipts or memos" -> DUE,OVERDUE\n- "overdue documentation" -> OVERDUE\n\nReturn ONLY the comma-separated status values - no explanations, no extra text.',
        placeholder: 'Describe which compliance statuses to include...',
      },
    },
    {
      id: 'purchasedAtStart',
      title: 'Purchased After',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp (e.g., 2026-01-01T00:00:00Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        placeholder: 'Describe the start date (e.g., "beginning of last month")...',
      },
    },
    {
      id: 'purchasedAtEnd',
      title: 'Purchased Before',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp (e.g., 2026-02-01T00:00:00Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        placeholder: 'Describe the end date (e.g., "end of last month")...',
      },
    },
    {
      id: 'updatedAtStart',
      title: 'Updated After',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp (e.g., 2026-01-01T00:00:00Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        placeholder: 'Describe the start date (e.g., "yesterday")...',
      },
    },
    {
      id: 'updatedAtEnd',
      title: 'Updated Before',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp (e.g., 2026-02-01T00:00:00Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_expenses' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        placeholder: 'Describe the end date (e.g., "now")...',
      },
    },
    {
      id: 'postedAtStart',
      title: 'Posted After',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp (e.g., 2026-01-01T00:00:00Z)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['list_card_transactions', 'list_cash_transactions'],
      },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        placeholder: 'Describe the start date (e.g., "last Monday")...',
      },
    },
    {
      id: 'lastUpdatedAfter',
      title: 'Updated After',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp (e.g., 2026-01-01T00:00:00Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_trips' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Generate an ISO 8601 timestamp. Return ONLY the timestamp string.',
        placeholder: 'Describe the start date (e.g., "last week")...',
      },
    },
    {
      id: 'memberUserIds',
      title: 'Member User IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs to filter spend limits by member',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_spend_limits' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a comma-separated list of Brex user IDs to filter spend limits by member based on the description.\n\nReturn ONLY the comma-separated user IDs - no explanations, no extra text.',
        placeholder: 'Describe which spend limit members to include...',
      },
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'Pagination cursor from a previous response',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'list_expenses',
          'list_card_transactions',
          'list_cash_transactions',
          'list_cash_accounts',
          'list_card_statements',
          'list_cash_statements',
          'list_users',
          'list_departments',
          'list_locations',
          'list_titles',
          'list_cards',
          'list_budgets',
          'list_spend_limits',
          'list_vendors',
          'list_transfers',
          'list_cost_centers',
          'list_legal_entities',
          'list_trips',
        ],
      },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Number of results to return (default 100; List Expenses caps at 100)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'list_expenses',
          'list_card_transactions',
          'list_cash_transactions',
          'list_cash_accounts',
          'list_card_statements',
          'list_cash_statements',
          'list_users',
          'list_departments',
          'list_locations',
          'list_titles',
          'list_cards',
          'list_budgets',
          'list_spend_limits',
          'list_vendors',
          'list_transfers',
          'list_cost_centers',
          'list_legal_entities',
          'list_trips',
        ],
      },
    },
  ],
  tools: {
    access: [
      'brex_list_expenses',
      'brex_get_expense',
      'brex_update_expense',
      'brex_upload_receipt',
      'brex_match_receipt',
      'brex_list_card_transactions',
      'brex_list_cash_transactions',
      'brex_list_card_accounts',
      'brex_list_cash_accounts',
      'brex_get_cash_account',
      'brex_list_card_statements',
      'brex_list_cash_statements',
      'brex_list_users',
      'brex_get_user',
      'brex_get_current_user',
      'brex_list_departments',
      'brex_list_locations',
      'brex_list_titles',
      'brex_list_cards',
      'brex_get_company',
      'brex_list_budgets',
      'brex_get_budget',
      'brex_create_budget',
      'brex_archive_budget',
      'brex_list_spend_limits',
      'brex_get_spend_limit',
      'brex_create_spend_limit',
      'brex_list_vendors',
      'brex_get_vendor',
      'brex_create_vendor',
      'brex_update_vendor',
      'brex_list_transfers',
      'brex_get_transfer',
      'brex_create_transfer',
      'brex_archive_spend_limit',
      'brex_create_card',
      'brex_delete_vendor',
      'brex_get_card',
      'brex_get_trip',
      'brex_invite_user',
      'brex_list_cost_centers',
      'brex_list_legal_entities',
      'brex_list_trips',
      'brex_lock_card',
      'brex_terminate_card',
      'brex_unlock_card',
      'brex_update_budget',
      'brex_update_card',
      'brex_update_spend_limit',
      'brex_update_user',
    ],
    config: {
      tool: (params) => `brex_${params.operation}`,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const { apiKey } = params
        const result: Record<string, unknown> = { apiKey }

        switch (operation) {
          case 'upload_receipt':
          case 'match_receipt': {
            const file = normalizeFileInput(params.file, { single: true })
            if (file) result.file = file
            break
          }
          case 'list_users': {
            result.name = blockFieldOrToolArg(context, params.userName, params.name) || undefined
            result.statuses =
              blockFieldOrToolArg(context, params.userStatuses, params.statuses) || undefined
            break
          }
          case 'invite_user':
            result.email = blockFieldOrToolArg(context, params.inviteEmail, params.email)
            break
          case 'update_user': {
            const status = blockFieldOrToolArg(context, params.userStatus, params.status)
            if (status) result.status = status
            break
          }
          case 'lock_card':
          case 'terminate_card':
            result.reason = blockFieldOrToolArg(context, params.cardChangeReason, params.reason)
            break
          case 'create_card': {
            const limitType = blockFieldOrToolArg(context, params.cardLimitType, params.limitType)
            result.limitType = limitType
            for (const field of CREATE_CARD_SPEND_CONTROL_FIELDS) {
              result[field] = toolCallArg(context, params[field])
            }
            if (limitType === 'CARD') {
              Object.assign(result, cardSpendControls(params))
              if (params.parentBudgetId) result.parentBudgetId = params.parentBudgetId
              if (params.policyId) result.policyId = params.policyId
            }
            break
          }
          case 'update_card':
            Object.assign(result, cardSpendControls(params))
            break
          case 'create_budget': {
            result.name = params.resourceName || toolCallArg(context, params.name)
            result.amount = toRequiredAmount(params.amount, 'Amount')
            break
          }
          case 'update_budget': {
            result.name =
              blockFieldOrToolArg(context, params.resourceName, params.name) || undefined
            const amount = toOptionalFiniteNumber(params.amount, 'Amount')
            if (amount !== undefined) result.amount = amount
            break
          }
          case 'create_spend_limit': {
            result.name = params.resourceName || toolCallArg(context, params.name)
            result.periodRecurrenceType =
              params.spendLimitPeriodRecurrenceType ||
              toolCallArg(context, params.periodRecurrenceType)
            result.baseLimitAmount = toRequiredAmount(params.baseLimitAmount, 'Base limit amount')
            const limitBufferPercentage = toOptionalFiniteNumber(
              params.limitBufferPercentage,
              'Limit buffer percentage'
            )
            if (limitBufferPercentage !== undefined)
              result.limitBufferPercentage = limitBufferPercentage
            const transactionLimitAmount = toOptionalFiniteNumber(
              params.transactionLimitAmount,
              'Transaction limit amount'
            )
            if (transactionLimitAmount !== undefined)
              result.transactionLimitAmount = transactionLimitAmount
            result.memberUserIds =
              params.spendLimitMemberUserIds || toolCallArg(context, params.memberUserIds)
            break
          }
          case 'update_spend_limit': {
            result.name =
              blockFieldOrToolArg(context, params.resourceName, params.name) || undefined
            result.periodRecurrenceType =
              blockFieldOrToolArg(
                context,
                params.spendLimitPeriodRecurrenceType,
                params.periodRecurrenceType
              ) || undefined
            const baseLimitAmount = toOptionalFiniteNumber(
              params.baseLimitAmount,
              'Base limit amount'
            )
            if (baseLimitAmount !== undefined) result.baseLimitAmount = baseLimitAmount
            const limitBufferPercentage = toOptionalFiniteNumber(
              params.limitBufferPercentage,
              'Limit buffer percentage'
            )
            if (limitBufferPercentage !== undefined)
              result.limitBufferPercentage = limitBufferPercentage
            const transactionLimitAmount = toOptionalFiniteNumber(
              params.transactionLimitAmount,
              'Transaction limit amount'
            )
            if (transactionLimitAmount !== undefined)
              result.transactionLimitAmount = transactionLimitAmount
            result.memberUserIds =
              blockFieldOrToolArg(context, params.spendLimitMemberUserIds, params.memberUserIds) ||
              undefined
            break
          }
          case 'create_vendor':
          case 'update_vendor': {
            result.email = params.vendorEmail || toolCallArg(context, params.email)
            result.phone = params.vendorPhone || toolCallArg(context, params.phone)
            const paymentAccounts = blockFieldOrToolArg(
              context,
              params.vendorPaymentAccounts,
              params.paymentAccounts
            )
            if (paymentAccounts) result.paymentAccounts = paymentAccounts
            break
          }
          case 'create_transfer': {
            result.cashAccountId = params.accountId || toolCallArg(context, params.cashAccountId)
            result.amount = toRequiredAmount(params.amount, 'Amount')
            const pproEnabled = toOptionalBoolean(params.isPproEnabled)
            if (pproEnabled !== undefined) result.isPproEnabled = pproEnabled
            break
          }
          default:
            break
        }

        if (PAGINATED_OPERATIONS.has(operation)) {
          if (params.cursor) result.cursor = String(params.cursor)
          if (params.limit) result.limit = String(params.limit)
        }

        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    apiKey: { type: 'string', description: 'Brex user token' },
    expenseId: { type: 'string', description: 'Expense ID' },
    memo: { type: 'string', description: 'New memo for the expense' },
    file: { type: 'json', description: 'Receipt file to upload (canonical param)' },
    receiptName: { type: 'string', description: 'Receipt file name including extension' },
    accountId: { type: 'string', description: 'Cash account ID' },
    userId: { type: 'string', description: 'User ID' },
    budgetId: { type: 'string', description: 'Budget ID' },
    spendLimitId: { type: 'string', description: 'Spend limit ID' },
    vendorId: { type: 'string', description: 'Vendor ID' },
    transferId: { type: 'string', description: 'Transfer ID' },
    email: { type: 'string', description: 'Email filter for listing users' },
    name: {
      type: 'string',
      description: 'Name filter for departments, locations, titles, cost centers, or vendors',
    },
    userName: { type: 'string', description: 'Name filter for listing users' },
    userIds: { type: 'string', description: 'Comma-separated user IDs filter' },
    statuses: { type: 'string', description: 'Comma-separated expense statuses filter' },
    paymentStatuses: { type: 'string', description: 'Comma-separated payment statuses filter' },
    purchasedAtStart: { type: 'string', description: 'Purchased-after ISO 8601 timestamp filter' },
    purchasedAtEnd: { type: 'string', description: 'Purchased-before ISO 8601 timestamp filter' },
    postedAtStart: { type: 'string', description: 'Posted-after ISO 8601 timestamp filter' },
    memberUserIds: {
      type: 'string',
      description: 'Comma-separated member user IDs filter for spend limits',
    },
    cursor: { type: 'string', description: 'Pagination cursor' },
    limit: { type: 'string', description: 'Number of results to return' },
    companyName: { type: 'string', description: 'Vendor company name' },
    vendorEmail: { type: 'string', description: 'Vendor email address' },
    vendorPhone: { type: 'string', description: 'Vendor phone number' },
    vendorPaymentInstrumentId: {
      type: 'string',
      description: "Vendor's payment instrument ID for the transfer counterparty",
    },
    amount: { type: 'string', description: 'Amount in the smallest unit of the currency' },
    currency: { type: 'string', description: 'ISO 4217 currency code' },
    description: {
      type: 'string',
      description: 'Description of the transfer, budget, or spend limit',
    },
    externalMemo: { type: 'string', description: 'External memo shown to the transfer recipient' },
    approvalType: { type: 'string', description: 'Transfer approval type (MANUAL)' },
    isPproEnabled: {
      type: 'boolean',
      description: 'Whether to enable Principal Protection (PPRO) on the transfer',
    },
    resourceName: { type: 'string', description: 'Name for the budget or spend limit' },
    parentBudgetId: { type: 'string', description: 'Parent budget ID' },
    periodRecurrenceType: {
      type: 'string',
      description: 'Budget period recurrence (WEEKLY, MONTHLY, QUARTERLY, YEARLY, ONE_TIME)',
    },
    startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
    endDate: { type: 'string', description: 'End date (YYYY-MM-DD)' },
    ownerUserIds: { type: 'string', description: 'Comma-separated owner user IDs' },
    spendLimitPeriodRecurrenceType: {
      type: 'string',
      description:
        'Spend limit period recurrence (PER_WEEK, PER_MONTH, PER_QUARTER, PER_YEAR, ONE_TIME)',
    },
    spendType: { type: 'string', description: 'Spend limit spend type' },
    expenseVisibility: {
      type: 'string',
      description: 'Spend limit expense visibility (SHARED, PRIVATE)',
    },
    authorizationVisibility: {
      type: 'string',
      description: 'Spend limit authorization visibility (PUBLIC, PRIVATE)',
    },
    limitIncreaseSetting: {
      type: 'string',
      description: 'Whether members can request limit increases',
    },
    autoTransferCardsSetting: {
      type: 'string',
      description: 'Auto transfer setting for virtual cards',
    },
    autoCreateLimitCardsSetting: {
      type: 'string',
      description: 'Auto limit card creation setting',
    },
    expensePolicyId: { type: 'string', description: 'Expense policy ID for the spend limit' },
    baseLimitAmount: {
      type: 'string',
      description: 'Base spend limit amount before increases/rollovers',
    },
    authorizationType: {
      type: 'string',
      description: 'Spend limit authorization type (HARD, SOFT)',
    },
    rolloverRefreshRate: { type: 'string', description: 'Spend limit rollover refresh rate' },
    limitBufferPercentage: { type: 'string', description: 'Flexible buffer percentage (0-100)' },
    transactionLimitAmount: { type: 'string', description: 'Per-transaction limit amount' },
    spendLimitMemberUserIds: {
      type: 'string',
      description: 'Comma-separated member user IDs for a new or updated spend limit',
    },
    cardId: { type: 'string', description: 'Card ID' },
    tripId: { type: 'string', description: 'Trip ID' },
    cardName: { type: 'string', description: 'Name for a new card' },
    cardType: { type: 'string', description: 'Card type (VIRTUAL, PHYSICAL)' },
    cardLimitType: { type: 'string', description: 'Card limit type (CARD, USER)' },
    spendLimitAmount: {
      type: 'string',
      description: 'Card spend limit in the smallest unit of the currency',
    },
    spendDuration: {
      type: 'string',
      description: 'Card spend limit reset period (MONTHLY, QUARTERLY, YEARLY, ONE_TIME)',
    },
    lockAfterDate: { type: 'string', description: 'Date after which the card locks (YYYY-MM-DD)' },
    allowedMerchants: { type: 'string', description: 'Comma-separated allowed merchant names' },
    blockedMerchants: { type: 'string', description: 'Comma-separated blocked merchant names' },
    policyId: { type: 'string', description: 'Expense policy ID for a new card' },
    mailingAddress: { type: 'json', description: 'Shipping address for a physical card' },
    cardChangeReason: { type: 'string', description: 'Reason for locking or terminating a card' },
    firstName: { type: 'string', description: 'First name of the invited user' },
    lastName: { type: 'string', description: 'Last name of the invited user' },
    inviteEmail: { type: 'string', description: 'Email address of the invited user' },
    userStatus: {
      type: 'string',
      description: 'New user status (ACTIVE, DISABLED, ARCHIVED, INACTIVE, DELETED)',
    },
    roleName: { type: 'string', description: 'Role name as shown in the Brex dashboard' },
    managerId: { type: 'string', description: "User ID of the user's manager" },
    departmentId: { type: 'string', description: 'Department ID' },
    locationId: { type: 'string', description: 'Location ID' },
    titleId: { type: 'string', description: 'Title ID' },
    costCenterId: { type: 'string', description: 'Cost center ID' },
    legalEntityId: { type: 'string', description: 'Legal entity ID' },
    metadata: { type: 'json', description: 'Key-value metadata for a card or user' },
    beneficiaryName: { type: 'string', description: 'Vendor beneficiary name' },
    vendorPaymentAccounts: {
      type: 'json',
      description: 'Vendor payment accounts (array of {details: {type, ...}})',
    },
    userStatuses: { type: 'string', description: 'Comma-separated user statuses filter' },
    departmentIds: { type: 'string', description: 'Comma-separated department IDs filter' },
    locationIds: { type: 'string', description: 'Comma-separated location IDs filter' },
    managerIds: { type: 'string', description: 'Comma-separated manager user IDs filter' },
    budgetIds: { type: 'string', description: 'Comma-separated budget IDs filter for expenses' },
    expenseTypes: { type: 'string', description: 'Comma-separated expense types filter' },
    complianceStatuses: {
      type: 'string',
      description: 'Comma-separated documentation compliance statuses filter',
    },
    updatedAtStart: { type: 'string', description: 'Updated-after ISO 8601 timestamp filter' },
    updatedAtEnd: { type: 'string', description: 'Updated-before ISO 8601 timestamp filter' },
    lastUpdatedAfter: {
      type: 'string',
      description: 'Trips updated-after ISO 8601 timestamp filter',
    },
  },
  outputs: {
    items: { type: 'json', description: 'Items returned by list operations' },
    nextCursor: { type: 'string', description: 'Cursor for fetching the next page of results' },
    accounts: { type: 'json', description: 'Card accounts returned by List Card Accounts' },
    id: { type: 'string', description: 'ID of the fetched or updated resource' },
    memo: { type: 'string', description: 'Memo on the expense' },
    status: {
      type: 'string',
      description: 'Status of the expense, user, card, spend limit, transfer, or trip',
    },
    paymentStatus: { type: 'string', description: 'Payment status of the expense' },
    expenseType: { type: 'string', description: 'Type of the expense' },
    category: { type: 'string', description: 'Merchant category of the expense' },
    merchantId: { type: 'string', description: 'Merchant ID' },
    merchant: { type: 'json', description: 'Merchant details' },
    budgetId: { type: 'string', description: 'Budget ID' },
    budget: { type: 'json', description: 'Budget details' },
    departmentId: { type: 'string', description: 'Department ID' },
    department: { type: 'json', description: 'Department details' },
    locationId: { type: 'string', description: 'Location ID' },
    location: { type: 'json', description: 'Location details' },
    userId: { type: 'string', description: 'User ID associated with the expense' },
    user: { type: 'json', description: 'User details' },
    originalAmount: { type: 'json', description: 'Original transaction amount' },
    billingAmount: { type: 'json', description: 'Amount billed to the account' },
    purchasedAmount: { type: 'json', description: 'Amount at the time of purchase' },
    usdEquivalentAmount: { type: 'json', description: 'USD equivalent amount' },
    purchasedAt: { type: 'string', description: 'Purchase timestamp' },
    updatedAt: { type: 'string', description: 'Last update timestamp' },
    paymentPostedAt: { type: 'string', description: 'Timestamp the payment was posted' },
    receipts: { type: 'json', description: 'Receipts attached to the expense' },
    dashboardUrl: { type: 'string', description: 'Link to the expense in the Brex dashboard' },
    receiptId: { type: 'string', description: 'ID of the uploaded or matched receipt' },
    receiptName: { type: 'string', description: 'Name the receipt was uploaded with' },
    expenseId: { type: 'string', description: 'ID of the expense the receipt was attached to' },
    firstName: { type: 'string', description: 'First name of the user' },
    lastName: { type: 'string', description: 'Last name of the user' },
    email: { type: 'string', description: 'Email address of the user or vendor' },
    managerId: { type: 'string', description: 'Manager ID of the user' },
    titleId: { type: 'string', description: 'Title ID of the user' },
    legalName: { type: 'string', description: 'Legal name of the company' },
    mailingAddress: {
      type: 'json',
      description: 'Mailing address of the company or physical card',
    },
    accountType: {
      type: 'string',
      description: 'Brex account type of the company, or type of the cash account',
    },
    name: { type: 'string', description: 'Name of the account, budget, spend limit, or trip' },
    currentBalance: { type: 'json', description: 'Current balance of the cash account' },
    availableBalance: { type: 'json', description: 'Available balance of the cash account' },
    accountNumber: { type: 'string', description: 'Bank account number of the cash account' },
    routingNumber: { type: 'string', description: 'Bank routing number of the cash account' },
    primary: { type: 'boolean', description: 'Whether the cash account is primary' },
    accountId: { type: 'string', description: 'Account ID of the budget or spend limit' },
    description: {
      type: 'string',
      description: 'Description of the budget, spend limit, or transfer',
    },
    parentBudgetId: { type: 'string', description: 'Parent budget ID' },
    ownerUserIds: { type: 'json', description: 'Owner user IDs of the budget or spend limit' },
    memberUserIds: { type: 'json', description: 'Member user IDs of the spend limit' },
    periodRecurrenceType: { type: 'string', description: 'Period recurrence type' },
    spendType: { type: 'string', description: 'Spend type of the spend limit' },
    startDate: { type: 'string', description: 'Start date of the budget or spend limit' },
    endDate: { type: 'string', description: 'End date of the budget or spend limit' },
    amount: { type: 'json', description: 'Amount of the budget or transfer' },
    spendBudgetStatus: { type: 'string', description: 'Status of the budget' },
    limitType: {
      type: 'string',
      description: 'Limit type of the budget (HARD, SOFT) or card (CARD, USER)',
    },
    currentPeriodBalance: {
      type: 'json',
      description: 'Current period balance of the spend limit',
    },
    authorizationSettings: {
      type: 'json',
      description: 'Authorization settings of the spend limit',
    },
    companyName: { type: 'string', description: 'Company name of the vendor' },
    phone: { type: 'string', description: 'Phone number of the vendor' },
    paymentAccounts: { type: 'json', description: 'Payment accounts of the vendor' },
    counterparty: { type: 'json', description: 'Counterparty of the transfer' },
    paymentType: { type: 'string', description: 'Payment type of the transfer' },
    processDate: { type: 'string', description: 'Process date of the transfer' },
    originatingAccount: { type: 'json', description: 'Originating account of the transfer' },
    cancellationReason: { type: 'string', description: 'Cancellation reason of the transfer' },
    estimatedDeliveryDate: {
      type: 'string',
      description: 'Estimated delivery date of the transfer',
    },
    creatorUserId: { type: 'string', description: 'ID of the user who created the transfer' },
    createdAt: { type: 'string', description: 'Creation timestamp of the transfer, card, or trip' },
    displayName: { type: 'string', description: 'Display name of the transfer' },
    externalMemo: { type: 'string', description: 'External memo of the transfer' },
    isPproEnabled: {
      type: 'boolean',
      description: 'Whether Principal Protection (PPRO) is enabled for the transfer',
    },
    imad: { type: 'string', description: 'IMAD of a wire transfer' },
    omad: { type: 'string', description: 'OMAD of a wire transfer' },
    budgetAmount: { type: 'json', description: 'Amount of the expense counted against the budget' },
    costCenterId: { type: 'string', description: 'Cost center ID of the expense or user' },
    costCenter: { type: 'json', description: 'Cost center of the expense (id, name)' },
    approvedAt: { type: 'string', description: 'Approval timestamp of the expense' },
    submittedAt: { type: 'string', description: 'Submission timestamp of the expense' },
    completionDate: { type: 'string', description: 'Payment completion date of the expense' },
    exportedAt: { type: 'string', description: 'Accounting export timestamp of the expense' },
    derivedComplianceStatus: {
      type: 'string',
      description: 'Compliance status of the expense (COMPLETED, DOCUMENTATION_DUE, REVIEW_DUE)',
    },
    tripId: { type: 'string', description: 'Trip ID of a trip expense' },
    bookingId: { type: 'string', description: 'Booking ID of a trip expense' },
    cardTransactionReferenceId: {
      type: 'string',
      description: 'Reference ID of the card transaction behind the expense',
    },
    legalEntityId: { type: 'string', description: 'Legal entity ID of the user or spend limit' },
    roleName: { type: 'string', description: 'Role of the user as shown in the Brex dashboard' },
    remoteDisplayId: {
      type: 'string',
      description: 'Identifier of the user in the connected IDP or HR system',
    },
    metadata: { type: 'json', description: 'Key-value metadata on the user or card' },
    owner: { type: 'json', description: 'Owner of the card (type, user_id)' },
    lastFour: { type: 'string', description: 'Last four digits of the card number' },
    cardName: { type: 'string', description: 'Name of the card' },
    cardType: { type: 'string', description: 'Type of the card (VIRTUAL, PHYSICAL)' },
    spendControls: {
      type: 'json',
      description:
        'Spend controls of the card (spend_limit, spend_available, spend_duration, lock_after_date, allowed/blocked merchants)',
    },
    billingAddress: { type: 'json', description: 'Billing address of the card' },
    expirationDate: { type: 'json', description: 'Expiration of the card (month, year)' },
    hasBeenTransferred: { type: 'boolean', description: 'Whether the card has been transferred' },
    partner: { type: 'string', description: 'Partner that manages the card' },
    startTimeUtc: { type: 'string', description: 'Start time of the spend limit in UTC' },
    endTimeUtc: { type: 'string', description: 'Expiry time of the spend limit in UTC' },
    expenseVisibility: { type: 'string', description: 'Expense visibility of the spend limit' },
    authorizationVisibility: {
      type: 'string',
      description: 'Authorization visibility of the spend limit',
    },
    merchantCategoryControls: {
      type: 'json',
      description: 'Allowed and blocked merchant categories of the spend limit',
    },
    transactionLimit: { type: 'json', description: 'Per-transaction limit of the spend limit' },
    limitIncreaseSetting: {
      type: 'string',
      description: 'Whether members can request limit increases on the spend limit',
    },
    autoTransferCardsSetting: {
      type: 'string',
      description: 'Auto transfer cards setting of the spend limit',
    },
    autoCreateLimitCardsSetting: {
      type: 'string',
      description: 'Auto create limit cards setting of the spend limit',
    },
    expensePolicyId: { type: 'string', description: 'Expense policy ID of the spend limit' },
    limitIncreaseRequestPolicyId: {
      type: 'string',
      description: 'Limit increase request policy ID of the spend limit',
    },
    limitApprovalPolicyId: {
      type: 'string',
      description: 'Limit increase approval policy ID of the spend limit',
    },
    deleted: { type: 'boolean', description: 'Whether the vendor was deleted' },
    bookerUserId: { type: 'string', description: 'ID of the user who booked the trip' },
    traveler: {
      type: 'json',
      description: 'Traveler of the trip (type, name, user_id, guest_email)',
    },
    version: { type: 'number', description: 'Current version of the trip' },
    billableAt: { type: 'string', description: 'When the trip became billable' },
    startsAt: { type: 'string', description: 'Start of the first booking in the trip' },
    endsAt: { type: 'string', description: 'End of the last booking in the trip' },
    tripReference: { type: 'string', description: 'Trip reference number' },
  },
}

export const BrexBlockMeta = {
  tags: ['payments'],
  url: 'https://www.brex.com',
  templates: [
    {
      icon: BrexIcon,
      title: 'Brex receipt auto-attach',
      prompt:
        'Build a workflow that takes an uploaded receipt file and sends it to Brex with the Match Receipt operation so Brex automatically pairs it with the right card expense.',
      modules: ['workflows', 'files'],
      category: 'operations',
      tags: ['automation'],
    },
    {
      icon: BrexIcon,
      title: 'Brex daily expense digest',
      prompt:
        'Build a scheduled workflow that runs every weekday morning, lists Brex expenses settled in the last 24 hours, summarizes total spend by merchant category, and posts the digest to a Slack channel.',
      modules: ['workflows', 'scheduled'],
      category: 'operations',
      tags: ['automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: BrexIcon,
      title: 'Brex memo enforcer',
      prompt:
        'Build a scheduled workflow that lists approved Brex expenses, finds ones missing a memo, has an agent draft a memo from the merchant and amount details, and updates each expense with the drafted memo.',
      modules: ['agent', 'workflows', 'scheduled'],
      category: 'operations',
      tags: ['automation'],
    },
    {
      icon: BrexIcon,
      title: 'Brex spend anomaly alert',
      prompt:
        'Build a scheduled workflow that lists recent Brex card transactions, flags any transaction above a configurable threshold, and emails the finance team a report of flagged transactions with merchant details.',
      modules: ['workflows', 'scheduled'],
      category: 'operations',
      tags: ['automation'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: BrexIcon,
      title: 'Brex cash balance monitor',
      prompt:
        'Build a scheduled workflow that checks Brex cash account balances every morning and sends a Slack alert when the available balance of any account drops below a set threshold.',
      modules: ['workflows', 'scheduled'],
      category: 'operations',
      tags: ['automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: BrexIcon,
      title: 'Brex budget utilization report',
      prompt:
        'Build a weekly workflow that lists Brex budgets and spend limits, computes utilization for each budget from its amount and current period balance, stores the results in a table, and emails a summary report.',
      modules: ['workflows', 'scheduled', 'tables'],
      category: 'operations',
      tags: ['automation'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: BrexIcon,
      title: 'Brex approved-invoice payment automation',
      prompt:
        'Build a workflow that takes an approved invoice (vendor name, amount, and memo), creates the vendor in Brex if it does not already exist, and creates a transfer from the company cash account to pay it.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['automation'],
    },
    {
      icon: BrexIcon,
      title: 'Brex team directory assistant',
      prompt:
        'Build an agent that answers questions about company spend and team structure by looking up Brex users, departments, locations, and their expenses on demand.',
      modules: ['agent'],
      category: 'productivity',
      tags: ['automation'],
    },
    {
      icon: BrexIcon,
      title: 'Brex employee offboarding',
      prompt:
        'Build a workflow triggered by a webhook from the HR system when an employee leaves: look up their Brex user by email, list their cards, terminate each one, and suspend the user, then post a summary of what was changed to Slack.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: BrexIcon,
      title: 'Brex vendor card issuance',
      prompt:
        'Build a workflow that takes an approved software purchase request (vendor name, requester email, and monthly amount), finds the requester in Brex, and issues them a virtual vendor card limited to that vendor with a monthly spend limit.',
      modules: ['workflows'],
      category: 'operations',
      tags: ['automation'],
    },
    {
      icon: BrexIcon,
      title: 'Brex vendor payment tracker',
      prompt:
        'Build a workflow that lists Brex vendors and recent transfers, reconciles transfer statuses against expected payments stored in a table, and flags any failed or delayed payments.',
      modules: ['workflows', 'tables'],
      category: 'operations',
      tags: ['automation'],
    },
  ],
  skills: [
    {
      name: 'spend-report',
      description:
        'Summarize Brex spend over a period, broken down by category, merchant, and user.',
      content:
        '# Spend Report\n\nBuild a clear summary of company spend from Brex expenses.\n\n## Steps\n1. List expenses filtered to the requested period using the purchased-at date filters.\n2. Group expenses by merchant category, merchant, and user, totaling billing amounts (amounts are in cents).\n3. Highlight the largest expenses and any with OUT_OF_POLICY status.\n\n## Output\nReturn total spend, a breakdown by category and merchant, the top spenders, and any flagged out-of-policy expenses with dashboard links.',
    },
    {
      name: 'attach-receipt',
      description: 'Upload a receipt file and attach it to the right Brex expense.',
      content:
        '# Attach a Receipt\n\nGet a receipt onto the correct Brex expense.\n\n## Steps\n1. If the target expense is known, use Upload Receipt with the expense ID.\n2. If not, use Match Receipt so Brex pairs the receipt with the right expense automatically.\n3. Confirm the upload succeeded and capture the receipt ID.\n\n## Output\nReturn the receipt ID, the receipt name, and the expense it was attached to (or note that Brex is matching it automatically).',
    },
    {
      name: 'memo-cleanup',
      description: 'Find Brex expenses missing memos and fill them in from merchant details.',
      content:
        '# Memo Cleanup\n\nKeep expense memos complete for accounting.\n\n## Steps\n1. List recent expenses and find ones with an empty memo.\n2. For each, draft a short memo from the merchant descriptor, category, and amount.\n3. Update each expense with the drafted memo using Update Expense Memo.\n\n## Output\nReturn the list of expenses updated, each with its new memo, and any expenses that could not be updated.',
    },
    {
      name: 'budget-utilization',
      description: 'Report utilization for Brex budgets and spend limits.',
      content:
        '# Budget Utilization\n\nShow how much of each budget and spend limit has been used.\n\n## Steps\n1. List budgets and capture each amount and status.\n2. List spend limits and capture each current period balance.\n3. Compute utilization where both an amount and a balance are available (amounts are in cents).\n\n## Output\nReturn each budget and spend limit with its owner, period, amount, and utilization, flagging any that are near or over their limit.',
    },
    {
      name: 'cash-balance-check',
      description: 'Check Brex cash account balances and recent account activity.',
      content:
        '# Cash Balance Check\n\nGive a quick read on company cash in Brex.\n\n## Steps\n1. List cash accounts and capture current and available balances (amounts are in cents).\n2. For the primary account, list recent cash transactions.\n3. Note any unusually large recent movements.\n\n## Output\nReturn each account with its balances, the most recent transactions for the primary account, and any large movements worth a look.',
    },
    {
      name: 'statement-reconciliation',
      description: 'Reconcile a Brex card statement period against its settled transactions.',
      content:
        '# Statement Reconciliation\n\nTie a card statement back to its underlying transactions.\n\n## Steps\n1. List card statements and pick the period to reconcile.\n2. List card transactions posted within that period using the posted-at filter.\n3. Compare transaction totals to the statement start and end balances and flag gaps.\n\n## Output\nReturn the statement period, its balances, the transaction total for the period, and any discrepancy that needs review.',
    },
    {
      name: 'pay-vendor',
      description: 'Pay a vendor from a Brex cash account, creating the vendor first if needed.',
      content:
        "# Pay a Vendor\n\nSend a payment to a vendor through Brex.\n\n## Steps\n1. List vendors and check if the target vendor already exists by name.\n2. If not, use Create Vendor with the company name (and email/phone and bank details as payment accounts if known).\n3. Use the vendor's payment_accounts entry to get the payment_instrument_id, then use Create Transfer with that ID, the cash account to pay from, the amount (in cents), a description, and an external memo.\n4. Confirm the transfer was created and note its status.\n\n## Output\nReturn the vendor used, the transfer ID and status, and the amount sent. Flag anything that requires manual approval (PENDING_APPROVAL status).",
    },
    {
      name: 'offboard-employee',
      description: "Shut off a departing employee's Brex cards and access.",
      content:
        "# Offboard an Employee\n\nRemove a departing employee's ability to spend through Brex.\n\n## Steps\n1. List users with the employee's exact email to get their user ID.\n2. List cards filtered to that user ID.\n3. Terminate each active or locked card with a reason of OTHER and a short description (or lock it instead if the company wants to review spend first).\n4. Update the user's status to DISABLED to suspend them.\n\n## Output\nReturn the user, every card and the action taken on it, and the user's new status. Flag any card that could not be changed.",
    },
  ],
} as const satisfies BlockMeta

export const BrexV2Block: BlockConfig = {
  ...BrexBlock,
  type: 'brex_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(BrexBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'brex',
    title: 'Brex Credential',
  }),
}
