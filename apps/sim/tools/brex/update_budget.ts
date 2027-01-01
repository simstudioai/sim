import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexGetBudgetResponse, BrexUpdateBudgetParams } from '@/tools/brex/types'
import { BREX_BUDGET_OUTPUTS } from '@/tools/brex/types'
import {
  BREX_API_BASE,
  buildBrexHeaders,
  isBlankBrexNumber,
  mapBrexBudget,
  parseBrexJson,
  splitBrexIdList,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const DELIVERY = defineBrexKeyedSite(
  'brex_update_budget',
  'nothing user-visible — the same budget fields are set to the same values'
)

export const brexUpdateBudgetTool: ToolConfig<
  BrexUpdateBudgetParams & BrexDeliveryContextParams,
  BrexGetBudgetResponse
> = {
  id: 'brex_update_budget',
  name: 'Brex Update Budget',
  description:
    "Update a Brex budget's name, description, amount, period, limit type, owners, parent, or dates",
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
    budgetId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the budget to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name for the budget',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New description of what the budget is used for',
    },
    parentBudgetId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the new parent budget',
    },
    periodRecurrenceType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New budget period (WEEKLY, MONTHLY, QUARTERLY, YEARLY, ONE_TIME)',
    },
    amount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'New budget amount in the smallest unit of the currency (e.g., cents for USD)',
    },
    currency: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ISO 4217 currency code for the amount (defaults to USD)',
    },
    ownerUserIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated user IDs of the budget owners (replaces the current owners)',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date the budget should start counting (YYYY-MM-DD)',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date the budget should stop counting (YYYY-MM-DD)',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v2/budgets/${safeUrlPathSegment(params.budgetId, 'budgetId')}`,
    method: 'PUT',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}
      if (params.name) body.name = params.name
      if (params.description) body.description = params.description
      if (params.parentBudgetId) body.parent_budget_id = params.parentBudgetId
      if (params.periodRecurrenceType) body.period_recurrence_type = params.periodRecurrenceType
      if (!isBlankBrexNumber(params.amount)) {
        body.amount = { amount: params.amount, currency: params.currency || 'USD' }
      }
      const ownerUserIds = splitBrexIdList(params.ownerUserIds)
      if (ownerUserIds) body.owner_user_ids = ownerUserIds
      if (params.startDate) body.start_date = params.startDate
      if (params.endDate) body.end_date = params.endDate
      if (Object.keys(body).length === 0) {
        throw new Error('Provide at least one field to update the budget')
      }
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexBudget(data) }
  },

  outputs: BREX_BUDGET_OUTPUTS,
}
