import type { SapConcurResponse, UpdateExpenseTaxParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateExpenseTaxTool: InternalToolConfig<UpdateExpenseTaxParams, SapConcurResponse> = {
  id: 'sap_concur_update_expense_tax',
  name: 'SAP Concur Update Expense Tax',
  description:
    'Update one tax on an expense in a submitted report (PATCH /expensereports/v4/reports/{reportId}/expenses/{expenseId}/tax/{taxAuthorityId}). Requires a company-level access token with the expense.report.tax.readwrite scope.',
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
      description: 'Expense ID',
    },
    taxAuthorityId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Tax authority ID of the tax to update (from Get Expense Taxes)',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON Merge Patch body. Updatable fields: taxTransactionAmount (number), reclaimTransactionAmount (number), taxCode (string), reclaimCode (string), customData ([{ id, value, isValid }]). Example: { "taxTransactionAmount": 25, "reclaimTransactionAmount": 12, "taxCode": "TC7", "reclaimCode": "RC7" }',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}/tax/${safeUrlPathSegment(params.taxAuthorityId, 'taxAuthorityId')}`,
      method: 'PATCH',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Empty body on success (HTTP 204 No Content)',
      optional: true,
    },
  },
}
