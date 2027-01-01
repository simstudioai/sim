import type { DeleteExpectedExpenseParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteExpectedExpenseTool: InternalToolConfig<
  DeleteExpectedExpenseParams,
  SapConcurResponse
> = {
  id: 'sap_concur_delete_expected_expense',
  name: 'SAP Concur Delete Expected Expense',
  description: 'Delete an expected expense (DELETE /travelrequest/v4/expenses/{expenseUuid}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    expenseUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expected expense UUID to delete',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/expenses/${safeUrlPathSegment(params.expenseUuid, 'expenseUuid')}`,
      method: 'DELETE',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'boolean', description: 'Concur delete response body: true on 200 OK' },
  },
}
