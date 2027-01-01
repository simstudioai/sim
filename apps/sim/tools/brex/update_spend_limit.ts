import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexGetSpendLimitResponse, BrexUpdateSpendLimitParams } from '@/tools/brex/types'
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
import { safeUrlPathSegment } from '@/tools/url-path'

const DELIVERY = defineBrexKeyedSite(
  'brex_update_spend_limit',
  'nothing user-visible — the same spend limit fields are set to the same values'
)

/** Optional string fields sent as-is when set, keyed by tool param with their Brex wire name. */
const STRING_FIELDS = [
  ['name', 'name'],
  ['description', 'description'],
  ['periodRecurrenceType', 'period_recurrence_type'],
  ['startDate', 'start_date'],
  ['endDate', 'end_date'],
  ['spendType', 'spend_type'],
  ['expenseVisibility', 'expense_visibility'],
  ['authorizationVisibility', 'authorization_visibility'],
  ['limitIncreaseSetting', 'limit_increase_setting'],
  ['autoTransferCardsSetting', 'auto_transfer_cards_setting'],
  ['autoCreateLimitCardsSetting', 'auto_create_limit_cards_setting'],
  ['expensePolicyId', 'expense_policy_id'],
  ['legalEntityId', 'legal_entity_id'],
  ['departmentId', 'department_id'],
] as const satisfies ReadonlyArray<readonly [keyof BrexUpdateSpendLimitParams, string]>

export const brexUpdateSpendLimitTool: ToolConfig<
  BrexUpdateSpendLimitParams & BrexDeliveryContextParams,
  BrexGetSpendLimitResponse
> = {
  id: 'brex_update_spend_limit',
  name: 'Brex Update Spend Limit',
  description:
    "Update a Brex spend limit's name, amount, period, authorization settings, members, owners, or policy",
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
    spendLimitId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the spend limit to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name for the spend limit',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New description of what the spend limit is used for',
    },
    periodRecurrenceType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New period type (PER_WEEK, PER_MONTH, PER_QUARTER, PER_YEAR, ONE_TIME)',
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
    spendType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether the spend limit can only be spent from cards it provisions (BUDGET_PROVISIONED_CARDS_ONLY, NON_BUDGET_PROVISIONED_CARDS_ALLOWED)',
    },
    expenseVisibility: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether expenses on this spend limit are viewable by all members (SHARED, PRIVATE)',
    },
    authorizationVisibility: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether the limit amount is visible to all members, or just controllers/bookkeepers/owners (PUBLIC, PRIVATE)',
    },
    limitIncreaseSetting: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether members can request limit increases (ENABLED, DISABLED)',
    },
    autoTransferCardsSetting: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How auto transfer works for virtual cards on this spend limit (DISABLED, ENABLED)',
    },
    autoCreateLimitCardsSetting: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How auto limit card creation works for members (DISABLED, ALL_MEMBERS)',
    },
    expensePolicyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the expense policy for this spend limit',
    },
    baseLimitAmount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New base limit, without increases/rollovers, in the smallest unit of the currency (e.g., cents for USD)',
    },
    currency: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ISO 4217 currency code for the amounts (defaults to USD)',
    },
    authorizationType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether authorizations decline based on available balance (HARD, SOFT)',
    },
    rolloverRefreshRate: {
      type: 'string',
      required: false,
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
    transactionLimitAmount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New per-transaction limit in the smallest unit of the currency (e.g., cents for USD)',
    },
    ownerUserIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated user IDs of the owners (replaces the current owners)',
    },
    memberUserIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated user IDs of the members (replaces the current members)',
    },
    legalEntityId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the legal entity the spend limit expenses are attributed to',
    },
    departmentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the department the spend limit expenses are attributed to',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v2/spend_limits/${safeUrlPathSegment(params.spendLimitId, 'spendLimitId')}`,
    method: 'PUT',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const currency = params.currency || 'USD'
      const body: Record<string, unknown> = {}
      for (const [param, field] of STRING_FIELDS) {
        const value = params[param]
        if (typeof value === 'string' && value) body[field] = value
      }

      const authorizationSettings: Record<string, unknown> = {}
      if (!isBlankBrexNumber(params.baseLimitAmount)) {
        authorizationSettings.base_limit = { amount: params.baseLimitAmount, currency }
      }
      if (!isBlankBrexNumber(params.limitBufferPercentage)) {
        authorizationSettings.limit_buffer_percentage = toBrexLimitBufferPercentage(
          params.limitBufferPercentage
        )
      }
      if (params.authorizationType) {
        authorizationSettings.authorization_type = params.authorizationType
      }
      if (params.rolloverRefreshRate) {
        authorizationSettings.rollover_refresh_rate = params.rolloverRefreshRate
      }
      if (Object.keys(authorizationSettings).length > 0) {
        body.authorization_settings = authorizationSettings
      }

      if (!isBlankBrexNumber(params.transactionLimitAmount)) {
        body.transaction_limit = { amount: params.transactionLimitAmount, currency }
      }
      const ownerUserIds = splitBrexIdList(params.ownerUserIds)
      if (ownerUserIds) body.owner_user_ids = ownerUserIds
      const memberUserIds = splitBrexIdList(params.memberUserIds)
      if (memberUserIds) body.member_user_ids = memberUserIds

      if (Object.keys(body).length === 0) {
        throw new Error('Provide at least one field to update the spend limit')
      }
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexSpendLimit(data) }
  },

  outputs: BREX_SPEND_LIMIT_OUTPUTS,
}
