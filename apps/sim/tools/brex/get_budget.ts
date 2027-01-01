import type { BrexGetBudgetParams, BrexGetBudgetResponse } from '@/tools/brex/types'
import { BREX_BUDGET_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexBudget, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetBudgetTool: ToolConfig<BrexGetBudgetParams, BrexGetBudgetResponse> = {
  id: 'brex_get_budget',
  name: 'Brex Get Budget',
  description: 'Get a Brex budget by its ID',
  version: '1.0.0',
  effect: 'read',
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
      description: 'ID of the budget to fetch',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v2/budgets/${safeUrlPathSegment(params.budgetId, 'budgetId')}`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexBudget(data) }
  },

  outputs: BREX_BUDGET_OUTPUTS,
}
