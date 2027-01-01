import type { GetAllocationParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getAllocationTool: InternalToolConfig<GetAllocationParams, SapConcurResponse> = {
  id: 'sap_concur_get_allocation',
  name: 'SAP Concur Get Allocation',
  description:
    'Get a single allocation (GET /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/allocations/{allocationId}).',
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
      description: 'Access context: TRAVELER or PROXY',
    },
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID',
    },
    allocationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Allocation ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/context/${safeUrlPathSegment(params.contextType, 'contextType')}/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/allocations/${safeUrlPathSegment(params.allocationId, 'allocationId')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Allocation detail payload',
      properties: {
        allocationId: { type: 'string', description: 'Unique allocation identifier' },
        accountCode: { type: 'string', optional: true, description: 'Ledger account code' },
        overLimitAccountCode: {
          type: 'string',
          optional: true,
          description: 'Account code applied to amounts over the per-allocation limit',
        },
        percentage: { type: 'number', description: 'Allocation percentage' },
        allocationAmount: {
          type: 'json',
          optional: true,
          description: 'Allocation amount (value, currencyCode)',
          properties: {
            value: { type: 'number', description: 'Amount value' },
            currencyCode: { type: 'string', description: 'ISO 4217 currency code' },
          },
        },
        approvedAmount: {
          type: 'json',
          optional: true,
          description: 'Pro-rated approved amount (value, currencyCode)',
          properties: {
            value: { type: 'number', description: 'Amount value' },
            currencyCode: { type: 'string', description: 'ISO 4217 currency code' },
          },
        },
        claimedAmount: {
          type: 'json',
          optional: true,
          description: 'Requested reimbursement amount (value, currencyCode)',
          properties: {
            value: { type: 'number', description: 'Amount value' },
            currencyCode: { type: 'string', description: 'ISO 4217 currency code' },
          },
        },
        customData: {
          type: 'array',
          optional: true,
          description: 'Custom field values (id, value, isValid)',
          items: {
            type: 'json',
            properties: {
              id: { type: 'string', description: 'Custom field identifier' },
              value: { type: 'string', description: 'Custom field value', optional: true },
              isValid: {
                type: 'boolean',
                description: 'Whether the value passes validation',
                optional: true,
              },
            },
          },
        },
        expenseId: { type: 'string', description: 'Associated expense identifier' },
        isSystemAllocation: {
          type: 'boolean',
          description: 'True when system-managed',
        },
        isPercentEdited: {
          type: 'boolean',
          description: 'True when the percentage was manually edited',
        },
      },
    },
  },
}
