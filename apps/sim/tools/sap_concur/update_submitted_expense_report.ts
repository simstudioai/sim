import type {
  SapConcurResponse,
  UpdateSubmittedExpenseReportParams,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateSubmittedExpenseReportTool: InternalToolConfig<
  UpdateSubmittedExpenseReportParams,
  SapConcurResponse
> = {
  id: 'sap_concur_update_submitted_expense_report',
  name: 'SAP Concur Update Submitted Expense Report',
  description:
    'Update a limited set of header fields on a submitted (not yet paid) expense report (PATCH /expensereports/v4/reports/{reportId}). Requires a company-level token (client_credentials grant).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID to update',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fields to update (JSON Merge Patch). Only businessPurpose, comment, customData ([{ id, value }]), name, and isPaperReceiptsReceived are accepted.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}`,
      method: 'PATCH',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'json', description: 'Empty (204 No Content)' },
  },
}
