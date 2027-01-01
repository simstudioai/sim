import type { DeleteReportCommentParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  reportResourcePath,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const deleteReportCommentTool: InternalToolConfig<
  DeleteReportCommentParams,
  SapConcurResponse
> = {
  id: 'sap_concur_delete_report_comment',
  name: 'SAP Concur Delete Report Comment',
  description:
    'Delete the latest comment on a report header (DELETE /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/comments — supported contexts: TRAVELER, PROXY). Leave userId empty to use a company-level token via /expensereports/v4/reports/{reportId}/comments.',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID. Omit to call with a company-level token through the system-user endpoint',
    },
    contextType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Access context: TRAVELER or PROXY. Required when userId is set',
    },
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
      path: reportResourcePath(params, '/comments'),
      method: 'DELETE',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: { type: 'json', description: 'Empty (204 No Content)' },
  },
}
