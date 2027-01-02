import type { ListReportsToApproveParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  reportAmountOutputProperties,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listReportsToApproveTool: InternalToolConfig<
  ListReportsToApproveParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_reports_to_approve',
  name: 'SAP Concur List Reports To Approve',
  description:
    'List expense reports awaiting approval (GET /expensereports/v4/users/{userId}/context/MANAGER/reportsToApprove).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Manager user UUID',
    },
    contextType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Access context: must be MANAGER (default)',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Report field name to sort by (e.g., reportDate)',
    },
    order: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort direction: asc or desc',
    },
    includeDelegateApprovals: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to include reports the caller can approve as a delegate',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/context/${safeUrlPathSegment(params.contextType?.trim() || 'MANAGER', 'contextType')}/reportsToApprove`,
      method: 'GET',
      query: buildListQuery({
        sort: params.sort,
        order: params.order,
        includeDelegateApprovals: params.includeDelegateApprovals,
      }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Array of reports awaiting approval (ReportToApprove[])',
      items: {
        type: 'json',
        properties: {
          reportId: { type: 'string', description: 'Unique report identifier' },
          name: { type: 'string', description: 'Report name' },
          reportDate: { type: 'string', description: 'Report date (YYYY-MM-DD)', optional: true },
          reportNumber: {
            type: 'string',
            description: 'User-friendly report number',
            optional: true,
          },
          submitDate: {
            type: 'string',
            description: 'Submission timestamp (ISO 8601 UTC)',
            optional: true,
          },
          approver: {
            type: 'json',
            description: 'Approver employee { employeeId, employeeUuid }',
            optional: true,
          },
          employee: {
            type: 'json',
            description: 'Report owner employee { employeeId, employeeUuid }',
            optional: true,
          },
          amountDueEmployee: {
            type: 'json',
            description: 'Amount due employee { value, currencyCode }',
            optional: true,
            properties: reportAmountOutputProperties,
          },
          claimedAmount: {
            type: 'json',
            description: 'Total claimed amount { value, currencyCode }',
            optional: true,
            properties: reportAmountOutputProperties,
          },
          totalApprovedAmount: {
            type: 'json',
            description: 'Total approved amount { value, currencyCode }',
            optional: true,
            properties: reportAmountOutputProperties,
          },
          hasExceptions: {
            type: 'boolean',
            description: 'Whether the report has exceptions',
            optional: true,
          },
          reportType: {
            type: 'string',
            description:
              'How the report was created: Regular, Reconciliation, Statement, or AutoCreated',
            optional: true,
          },
          links: { type: 'array', description: 'HATEOAS links', optional: true },
        },
      },
    },
  },
}
