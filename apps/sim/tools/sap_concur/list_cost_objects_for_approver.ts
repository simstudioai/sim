import type { ListCostObjectsForApproverParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig, OutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const amountProperties: Record<string, OutputProperty> = {
  value: { type: 'number', description: 'Amount' },
  currencyCode: { type: 'string', description: 'ISO 4217 currency code' },
}

export const listCostObjectsForApproverTool: InternalToolConfig<
  ListCostObjectsForApproverParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_cost_objects_for_approver',
  name: 'SAP Concur List Cost Objects For Approver',
  description:
    'List the cost objects on a report that the calling approver or their delegators can approve (GET /expensereports/v4/users/{userId}/reports/{reportId}/costObjectsForApprover).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Approver user UUID',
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
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/costObjectsForApprover`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Cost objects on the report',
      items: {
        type: 'json',
        properties: {
          name: { type: 'string', description: 'Cost object name' },
          approverId: { type: 'string', description: 'Cost object approver ID' },
          approvedAmount: {
            type: 'json',
            description: 'Approved amount in the report currency',
            properties: amountProperties,
          },
          claimedAmount: {
            type: 'json',
            description: 'Claimed amount in the report currency',
            properties: amountProperties,
          },
          expenses: {
            type: 'array',
            description: 'Expenses tied to the cost object',
            items: {
              type: 'json',
              properties: {
                id: { type: 'string', description: 'Expense ID' },
                approvedAmount: {
                  type: 'json',
                  description: 'Approved amount in the report currency',
                  properties: amountProperties,
                },
                claimedAmount: {
                  type: 'json',
                  description: 'Claimed amount in the report currency (listed in the schema)',
                  optional: true,
                  properties: amountProperties,
                },
                postedAmount: {
                  type: 'json',
                  description: 'Posted amount in the report currency (shown in the example)',
                  optional: true,
                  properties: amountProperties,
                },
              },
            },
          },
          isOwnedByCaller: {
            type: 'boolean',
            description: 'Whether the caller is one of the cost object owners',
          },
          isFullyApproved: {
            type: 'boolean',
            description: 'Whether the cost object approval flow is complete',
          },
          isApprovableAsUser: {
            type: 'boolean',
            description: 'Whether the cost object is pending approval by the caller',
          },
          isApprovableAsDelegate: {
            type: 'boolean',
            description: 'Whether the cost object is pending approval by the caller as a delegate',
          },
        },
      },
    },
  },
}
