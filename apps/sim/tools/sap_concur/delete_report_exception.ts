import type { DeleteReportExceptionParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteReportExceptionTool: InternalToolConfig<
  DeleteReportExceptionParams,
  SapConcurResponse
> = {
  id: 'sap_concur_delete_report_exception',
  name: 'SAP Concur Delete Report Exception',
  description:
    'Remove an exception from a report header by code as a system user (DELETE /expensereports/v4/reports/{reportId}/exceptions/{exceptionCode}).',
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
    exceptionCode: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Code of the exception to remove (e.g. MISSREQFLD)',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/exceptions/${safeUrlPathSegment(params.exceptionCode, 'exceptionCode')}`,
      method: 'DELETE',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'json', description: 'Empty (204 No Content)' },
  },
}
