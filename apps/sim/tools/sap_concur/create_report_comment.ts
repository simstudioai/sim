import type { CreateReportCommentParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  reportResourcePath,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
  trimRequired,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const createReportCommentTool: InternalToolConfig<
  CreateReportCommentParams,
  SapConcurResponse
> = {
  id: 'sap_concur_create_report_comment',
  name: 'SAP Concur Create Report Comment',
  description:
    'Create a comment on a report (POST /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/comments). Leave userId empty to use a company-level token via /expensereports/v4/reports/{reportId}/comments.',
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
      description: 'Access context: TRAVELER, MANAGER, or PROXY. Required when userId is set',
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
      description: 'Comment text to add',
    },
  },
  operation: {
    input: (params) => {
      const comment = trimRequired(params.comment, 'comment')
      return {
        ...baseSapConcurInput(params),
        path: reportResourcePath(params, '/comments'),
        method: 'POST',
        body: { comment },
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Created comment response (Concur returns 201 Created with URI)',
      properties: {
        uri: {
          type: 'string',
          description: 'Resource URI of the created comment',
          optional: true,
        },
      },
    },
  },
}
