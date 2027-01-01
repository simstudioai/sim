import type { ListExceptionsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  reportResourcePath,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listExceptionsTool: InternalToolConfig<ListExceptionsParams, SapConcurResponse> = {
  id: 'sap_concur_list_exceptions',
  name: 'SAP Concur List Report Exceptions',
  description:
    'List exceptions on a report (GET /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/exceptions). Leave userId empty to use a company-level token via /expensereports/v4/reports/{reportId}/exceptions.',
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
    excludeExpenses: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return only exceptions for the report header, excluding expense-level and allocation-level exceptions (default false)',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: reportResourcePath(params, '/exceptions'),
      method: 'GET',
      query: buildListQuery({ excludeExpenses: params.excludeExpenses }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description:
        'Exceptions on the report, including expense- and allocation-level ones unless excludeExpenses is true',
      items: {
        type: 'json',
        properties: {
          exceptionCode: { type: 'string', description: 'Unique exception code' },
          exceptionVisibility: {
            type: 'string',
            description: 'Visibility scope: ALL, APPROVER_PROCESSOR, or PROCESSOR',
          },
          isBlocking: {
            type: 'boolean',
            description: 'Whether the exception prevents report submission',
          },
          message: {
            type: 'string',
            description: "Description of the exception in the user's language",
            optional: true,
          },
          expenseId: {
            type: 'string',
            description: 'Related expense entry ID',
            optional: true,
          },
          allocationId: {
            type: 'string',
            description: 'Related allocation ID, if any',
            optional: true,
          },
          parentExpenseId: {
            type: 'string',
            description: 'Parent expense ID for itemized entries',
            optional: true,
          },
        },
      },
    },
  },
}
