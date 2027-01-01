import { expectedExpenseOutputProperties } from '@/tools/sap_concur/outputs'
import type { GetExpectedExpenseParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getExpectedExpenseTool: InternalToolConfig<
  GetExpectedExpenseParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_expected_expense',
  name: 'SAP Concur Get Expected Expense',
  description: 'Get an expected expense (GET /travelrequest/v4/expenses/{expenseUuid}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    expenseUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expected expense UUID',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. When omitted with a company token, the default system user is used.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/expenses/${safeUrlPathSegment(params.expenseUuid, 'expenseUuid')}`,
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Expected expense',
      properties: expectedExpenseOutputProperties,
    },
  },
}
