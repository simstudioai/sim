import type { BrexArchiveBudgetParams, BrexArchiveBudgetResponse } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, parseBrexOptionalJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexArchiveBudgetTool: ToolConfig<BrexArchiveBudgetParams, BrexArchiveBudgetResponse> =
  {
    id: 'brex_archive_budget',
    name: 'Brex Archive Budget',
    description:
      'Archive a Brex budget, making any spend limits beneath it unusable for future expenses and removing it from the UI',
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
        description: 'ID of the budget to archive',
      },
    },

    request: {
      url: (params) =>
        `${BREX_API_BASE}/v2/budgets/${safeUrlPathSegment(params.budgetId, 'budgetId')}/archive`,
      method: 'POST',
      headers: (params) => buildBrexHeaders(params.apiKey),
    },

    transformResponse: async (response, params) => {
      const data = await parseBrexOptionalJson(response)
      return {
        success: true,
        output: {
          budgetId: (data.budget_id as string | undefined) ?? params?.budgetId ?? '',
          spendBudgetStatus: (data.spend_budget_status as string | undefined) ?? 'ARCHIVED',
        },
      }
    },

    outputs: {
      budgetId: { type: 'string', description: 'ID of the archived budget' },
      spendBudgetStatus: {
        type: 'string',
        description: 'Status of the budget after archiving',
        optional: true,
      },
    },
  }
