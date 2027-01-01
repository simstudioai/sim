import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCreateSpendLimitParams, BrexGetSpendLimitResponse } from '@/tools/brex/types'
import { BREX_SPEND_LIMIT_OUTPUTS } from '@/tools/brex/types'
import {
  BREX_API_BASE,
  buildBrexHeaders,
  isBlankBrexNumber,
  mapBrexSpendLimit,
  parseBrexJson,
  splitBrexIdList,
  toBrexLimitBufferPercentage,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

const DELIVERY = defineBrexKeyedSite(
  'brex_create_spend_limit',
  'a second card program of the same size would be created, doubling the spend the company has authorized'
)

export const brexCreateSpendLimitTool: ToolConfig<
  BrexCreateSpendLimitParams & BrexDeliveryContextParams,
  BrexGetSpendLimitResponse
> = {
  id: 'brex_create_spend_limit',
  name: 'Brex Create Spend Limit',
  description: 'Create a new spend limit (hard-authorization card program) in the Brex account',
  version: '1.0.0',
  effect: 'write',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name for the spend limit',
    },
    periodRecurrenceType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Period type of the spend limit (PER_WEEK, PER_MONTH, PER_QUARTER, PER_YEAR, ONE_TIME)',
    },
    spendType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Whether the spend limit can only be spent from cards it provisions (BUDGET_PROVISIONED_CARDS_ONLY, NON_BUDGET_PROVISIONED_CARDS_ALLOWED)',
    },
    expenseVisibility: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Whether expenses on this spend limit are viewable by all members (SHARED, PRIVATE)',
    },
    authorizationVisibility: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Whether the limit amount is visible to all members, or just controllers/bookkeepers/owners (PUBLIC, PRIVATE)',
    },
    limitIncreaseSetting: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Whether members can request limit increases (ENABLED, DISABLED)',
    },
    autoTransferCardsSetting: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'How auto transfer works for virtual cards on this spend limit (DISABLED, ENABLED)',
    },
    autoCreateLimitCardsSetting: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'How auto limit card creation works for members (DISABLED, ALL_MEMBERS)',
    },
    expensePolicyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the expense policy corresponding to this spend limit',
    },
    baseLimitAmount: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Base spend limit amount, without increases/rollovers, in the smallest unit of the currency (e.g., cents for USD)',
    },
    currency: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ISO 4217 currency code for the base limit (defaults to USD)',
    },
    authorizationType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Whether authorizations decline based on available balance (HARD, SOFT)',
    },
    rolloverRefreshRate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Recurrence at which rolled-over unused funds stop rolling over (OFF, NEVER, PER_MONTH, PER_QUARTER, PER_YEAR)',
    },
    limitBufferPercentage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Flexible buffer on the limit as a whole-number percentage from 0 to 100',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description of what the spend limit is used for',
    },
    parentBudgetId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the parent budget',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date the spend limit should start counting (YYYY-MM-DD)',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date the spend limit should expire (YYYY-MM-DD)',
    },
    transactionLimitAmount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Per-transaction limit this spend limit enforces, in the smallest unit of the currency',
    },
    ownerUserIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated user IDs of the spend limit owners',
    },
    memberUserIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated user IDs of the spend limit members',
    },
    legalEntityId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of the legal entity the spend limit expenses are attributed to (defaults to the account default)',
    },
    departmentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the department the spend limit expenses are attributed to',
    },
  },

  request: {
    url: () => `${BREX_API_BASE}/v2/spend_limits`,
    method: 'POST',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const currency = params.currency || 'USD'
      const body: Record<string, unknown> = {
        name: params.name,
        period_recurrence_type: params.periodRecurrenceType,
        spend_type: params.spendType,
        expense_visibility: params.expenseVisibility,
        authorization_visibility: params.authorizationVisibility,
        limit_increase_setting: params.limitIncreaseSetting,
        auto_transfer_cards_setting: params.autoTransferCardsSetting,
        auto_create_limit_cards_setting: params.autoCreateLimitCardsSetting,
        expense_policy_id: params.expensePolicyId,
        authorization_settings: {
          base_limit: {
            amount: params.baseLimitAmount,
            currency,
          },
          authorization_type: params.authorizationType,
          rollover_refresh_rate: params.rolloverRefreshRate,
          ...(!isBlankBrexNumber(params.limitBufferPercentage)
            ? { limit_buffer_percentage: toBrexLimitBufferPercentage(params.limitBufferPercentage) }
            : {}),
        },
      }
      if (params.description) body.description = params.description
      if (params.parentBudgetId) body.parent_budget_id = params.parentBudgetId
      if (params.startDate) body.start_date = params.startDate
      if (params.endDate) body.end_date = params.endDate
      if (!isBlankBrexNumber(params.transactionLimitAmount)) {
        body.transaction_limit = { amount: params.transactionLimitAmount, currency }
      }
      const ownerUserIds = splitBrexIdList(params.ownerUserIds)
      if (ownerUserIds) body.owner_user_ids = ownerUserIds
      const memberUserIds = splitBrexIdList(params.memberUserIds)
      if (memberUserIds) body.member_user_ids = memberUserIds
      if (params.legalEntityId) body.legal_entity_id = params.legalEntityId
      if (params.departmentId) body.department_id = params.departmentId
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexSpendLimit(data) }
  },

  outputs: BREX_SPEND_LIMIT_OUTPUTS,
}
