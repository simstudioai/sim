import type { ListReportCommentsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  reportResourcePath,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listReportCommentsTool: InternalToolConfig<
  ListReportCommentsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_report_comments',
  name: 'SAP Concur List Report Comments',
  description:
    'List comments on a report (GET /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/comments). Leave userId empty to use a company-level token via /expensereports/v4/reports/{reportId}/comments.',
  version: '1.0.0',
  effect: 'read',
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
    includeAllComments: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include comments from all expenses in the report (default false)',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: reportResourcePath(params, '/comments'),
      method: 'GET',
      query: buildListQuery({ includeAllComments: params.includeAllComments }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Array of report comment entries',
      items: {
        type: 'json',
        properties: {
          comment: { type: 'string', description: 'Comment text' },
          creationDate: {
            type: 'string',
            description: 'Comment creation timestamp (ISO 8601)',
          },
          expenseId: {
            type: 'string',
            description: 'Related expense entry ID (null for report header comments)',
            optional: true,
          },
          isAuditorComment: {
            type: 'boolean',
            description: 'Whether the comment was added by an auditor',
          },
          isLatest: {
            type: 'boolean',
            description: 'Whether this is the latest comment',
          },
          createdForEmployeeId: {
            type: 'string',
            description: 'Employee ID the comment was created for',
          },
          author: {
            type: 'json',
            description: 'Comment author',
            properties: {
              employeeId: { type: 'string', description: 'Employee identifier', optional: true },
              employeeUuid: { type: 'string', description: 'Employee UUID', optional: true },
            },
          },
          createdForEmployee: {
            type: 'json',
            description: 'Employee the comment was created for',
            properties: {
              employeeId: { type: 'string', description: 'Employee identifier', optional: true },
              employeeUuid: { type: 'string', description: 'Employee UUID', optional: true },
            },
          },
          stepInstanceId: {
            type: 'string',
            description: 'Workflow step instance identifier',
            optional: true,
          },
        },
      },
    },
  },
}
