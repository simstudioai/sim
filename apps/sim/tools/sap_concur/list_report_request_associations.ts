import type {
  ListReportRequestAssociationsParams,
  SapConcurResponse,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listReportRequestAssociationsTool: InternalToolConfig<
  ListReportRequestAssociationsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_report_request_associations',
  name: 'SAP Concur List Report Request Associations',
  description:
    'List the travel requests associated with an expense report (GET /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/requestassociations).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Concur user UUID',
    },
    contextType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Access context: TRAVELER, MANAGER, PROCESSOR, or PROXY',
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
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/context/${safeUrlPathSegment(params.contextType, 'contextType')}/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/requestassociations`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Requests associated with the report',
      properties: {
        requests: {
          type: 'array',
          description: 'Associated requests',
          items: {
            type: 'json',
            properties: {
              id: { type: 'string', description: 'Request ID' },
            },
          },
        },
      },
    },
  },
}
