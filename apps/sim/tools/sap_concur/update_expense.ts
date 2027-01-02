import type { SapConcurResponse, UpdateExpenseParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateExpenseTool: InternalToolConfig<UpdateExpenseParams, SapConcurResponse> = {
  id: 'sap_concur_update_expense',
  name: 'SAP Concur Update Expense',
  description:
    'Update an expense (PATCH /expensereports/v4/reports/{reportId}/expenses/{expenseId}). Only a company-level access token is accepted; a user-level token is rejected. Only businessPurpose, customData, expenseSource, isExpenseRejected and isPaperReceiptReceived can be changed. A submitted report cannot be updated once it has reached a Paid workflow status. It also works on unsubmitted reports, with the same limited set of fields.',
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
      description: 'Expense ID to update',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'PATCH body. Allowed fields: businessPurpose (string, max 64), customData (CustomData[]), expenseSource (required: EA|MOB|OTHER|SE|TA|TR|UI), isExpenseRejected (boolean), isPaperReceiptReceived (boolean).',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}`,
      method: 'PATCH',
      body: params.body,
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
