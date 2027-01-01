import type { SapConcurResponse, UpdateReportCommentParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  reportResourcePath,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
  trimRequired,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const updateReportCommentTool: InternalToolConfig<
  UpdateReportCommentParams,
  SapConcurResponse
> = {
  id: 'sap_concur_update_report_comment',
  name: 'SAP Concur Update Report Comment',
  description:
    'Replace the text of the latest comment on a report header (PUT /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/comments — supported contexts: TRAVELER, PROXY). Leave userId empty to use a company-level token via /expensereports/v4/reports/{reportId}/comments.',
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
    comment: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New comment text',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: reportResourcePath(params, '/comments'),
      method: 'PUT',
      body: { comment: trimRequired(params.comment, 'comment') },
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Comment save response',
      properties: {
        uri: { type: 'string', description: 'URI of the comment', optional: true },
      },
    },
  },
}
