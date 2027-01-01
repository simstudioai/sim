import type {
  DisassociateReportCashAdvancesParams,
  SapConcurResponse,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import { splitList } from '@/tools/shared/list'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const disassociateReportCashAdvancesTool: InternalToolConfig<
  DisassociateReportCashAdvancesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_disassociate_report_cash_advances',
  name: 'SAP Concur Disassociate Report Cash Advances',
  description:
    'Remove cash advances from an expense report (DELETE /expensereports/v4/reports/{reportId}/cashAdvances?cashAdvanceIds=...).',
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
      description: 'Cash advance IDs (UUIDs) to remove, as a comma-separated list or array',
    },
  },
  operation: {
    input: (params) => {
      const cashAdvanceIds = splitList(params.cashAdvanceIds)
      if (cashAdvanceIds.length === 0) throw new Error('cashAdvanceIds is required')
      // The endpoint repeats cashAdvanceIds once per ID, which the flat query record cannot express.
      const search = new URLSearchParams(cashAdvanceIds.map((id) => ['cashAdvanceIds', id]))
      return {
        ...baseSapConcurInput(params),
        path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/cashAdvances?${search.toString()}`,
        method: 'DELETE',
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'json', description: 'Empty (204 No Content)' },
  },
}
