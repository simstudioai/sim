import type { SapConcurResponse, UpdateAllocationParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateAllocationTool: InternalToolConfig<UpdateAllocationParams, SapConcurResponse> = {
  id: 'sap_concur_update_allocation',
  name: 'SAP Concur Update Allocation',
  description:
    'Update an allocation (PATCH /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/allocations/{allocationId}).',
  version: '1.0.0',
  effect: 'write',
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
      description: 'Access context: TRAVELER or PROXY (write requires expense.report.readwrite)',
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
      description: 'Allocation ID to update',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON Merge Patch (RFC 7386) payload. Must be the two-key envelope { "allocation": { "customData": [{ "id": "custom9", "value": "...", "isValid": true }] }, "expenseIds": ["29EE..."] }.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/context/${safeUrlPathSegment(params.contextType, 'contextType')}/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/allocations/${safeUrlPathSegment(params.allocationId, 'allocationId')}`,
      method: 'PATCH',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Empty body on success (Concur returns 204 No Content)',
      optional: true,
    },
  },
}
