import type { AssociateReportCashAdvancesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import { splitList } from '@/tools/shared/list'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const associateReportCashAdvancesTool: InternalToolConfig<
  AssociateReportCashAdvancesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_associate_report_cash_advances',
  name: 'SAP Concur Associate Report Cash Advances',
  description:
    "Set the cash advances associated with an expense report (POST /expensereports/v4/reports/{reportId}/cashAdvances). Replaces all of the report's existing associations; any invalid ID fails the whole request.",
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
    cashAdvanceIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Cash advance IDs (UUIDs) as a comma-separated list or array. These become the complete set of associations.',
    },
  },
  operation: {
    input: (params) => {
      const cashAdvanceIds = splitList(params.cashAdvanceIds)
      if (cashAdvanceIds.length === 0) throw new Error('cashAdvanceIds is required')
      return {
        ...baseSapConcurInput(params),
        path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/cashAdvances`,
        method: 'POST',
        body: { cashAdvanceIds },
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Association response (201 Created)',
      properties: {
        uri: {
          type: 'string',
          description: "URI for retrieving the report's cash advance associations",
          optional: true,
        },
      },
    },
  },
}
