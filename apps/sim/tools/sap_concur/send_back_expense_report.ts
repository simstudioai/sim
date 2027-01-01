import type { SapConcurResponse, SendBackExpenseReportParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const sendBackExpenseReportTool: InternalToolConfig<
  SendBackExpenseReportParams,
  SapConcurResponse
> = {
  id: 'sap_concur_send_back_expense_report',
  name: 'SAP Concur Send Back Expense Report',
  description:
    'Send an expense report back to its owner (PATCH /expensereports/v4/reports/{reportId}/sendBack with a company token, or /users/{userId}/context/MANAGER/reports/{reportId}/sendBack when userId is set). Required body field: comment.',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Approver user UUID. Set only with a user-level token (password grant) to send back as that approver via the MANAGER context; leave empty to use the company-level endpoint.',
    },
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID to send back',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Request body — `comment` is required by Concur (e.g., { "comment": "Missing receipt" }). Optional fields: `expectedStepCode`, `expectedStepSequence`.',
    },
  },
  operation: {
    input: (params) => {
      const reportId = safeUrlPathSegment(params.reportId, 'reportId')
      const userId = typeof params.userId === 'string' ? params.userId.trim() : params.userId
      return {
        ...baseSapConcurInput(params),
        path: userId
          ? `/expensereports/v4/users/${safeUrlPathSegment(userId, 'userId')}/context/MANAGER/reports/${reportId}/sendBack`
          : `/expensereports/v4/reports/${reportId}/sendBack`,
        method: 'PATCH',
        body: params.body,
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'json', description: 'Empty (204 No Content)' },
  },
}
