import type { ApproveExpenseReportParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const approveExpenseReportTool: InternalToolConfig<
  ApproveExpenseReportParams,
  SapConcurResponse
> = {
  id: 'sap_concur_approve_expense_report',
  name: 'SAP Concur Approve Expense Report',
  description:
    'Approve an expense report, advancing it to the next workflow step (PATCH /expensereports/v4/reports/{reportId}/approve with a company token, or /users/{userId}/context/MANAGER/reports/{reportId}/approve when userId is set). Optional body fields: comment, expenseRejectedComment (required if the report has rejected expenses), expectedStepCode, expectedStepSequence, statusId (default A_APPR).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Approver user UUID. Set only with a user-level token (password grant) to approve as that approver via the MANAGER context; leave empty to use the company-level endpoint.',
    },
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID to approve',
    },
    body: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Optional request body. All fields are optional: `comment` (e.g., { "comment": "Approved" }), `expenseRejectedComment` (required only if the report contains rejected expenses), `expectedStepCode`, `expectedStepSequence`, `statusId` (defaults to "A_APPR").',
    },
  },
  operation: {
    input: (params) => {
      const reportId = safeUrlPathSegment(params.reportId, 'reportId')
      const userId = typeof params.userId === 'string' ? params.userId.trim() : params.userId
      return {
        ...baseSapConcurInput(params),
        path: userId
          ? `/expensereports/v4/users/${safeUrlPathSegment(userId, 'userId')}/context/MANAGER/reports/${reportId}/approve`
          : `/expensereports/v4/reports/${reportId}/approve`,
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
