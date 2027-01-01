import type { ListReportCashAdvancesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listReportCashAdvancesTool: InternalToolConfig<
  ListReportCashAdvancesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_report_cash_advances',
  name: 'SAP Concur List Report Cash Advances',
  description:
    'List the IDs of cash advances associated with an expense report (GET /expensereports/v4/reports/{reportId}/cashAdvances).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/cashAdvances`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Cash advances associated with the report',
      properties: {
        cashAdvances: {
          type: 'array',
          description: 'Associated cash advances',
          items: {
            type: 'json',
            properties: {
              id: { type: 'string', description: 'Cash advance ID (UUID)' },
            },
          },
        },
      },
    },
  },
}
