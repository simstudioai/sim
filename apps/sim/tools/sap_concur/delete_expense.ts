import type { DeleteExpenseParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteExpenseTool: InternalToolConfig<DeleteExpenseParams, SapConcurResponse> = {
  id: 'sap_concur_delete_expense',
  name: 'SAP Concur Delete Expense',
  description:
    'Delete an expense (DELETE /expensereports/v4/reports/{reportId}/expenses/{expenseId}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID',
    },
    expenseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense ID to delete',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}`,
      method: 'DELETE',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description:
        'Empty body on success (HTTP 204 No Content). Error details when status is non-2xx',
      optional: true,
    },
  },
}
