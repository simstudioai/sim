import type { AddReportExceptionParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
  trimRequired,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const addReportExceptionTool: InternalToolConfig<
  AddReportExceptionParams,
  SapConcurResponse
> = {
  id: 'sap_concur_add_report_exception',
  name: 'SAP Concur Add Report Exception',
  description:
    'Add an exception to a report header as a system user (PUT /expensereports/v4/reports/{reportId}/exceptions).',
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
      description: 'Exception code configured in Concur (e.g. MISSREQFLD)',
    },
    exceptionVisibility: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Who can see the exception: ALL (traveler, approver, processor), APPROVER_PROCESSOR, or PROCESSOR',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/exceptions`,
      method: 'PUT',
      body: {
        exceptionCode: trimRequired(params.exceptionCode, 'exceptionCode'),
        exceptionVisibility: trimRequired(params.exceptionVisibility, 'exceptionVisibility'),
      },
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'json', description: 'Empty (200 OK with no content)' },
  },
}
