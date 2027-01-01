import { travelRequestAllocationOutputProperties } from '@/tools/sap_concur/outputs'
import type {
  SapConcurResponse,
  UpdateTravelRequestAllocationParams,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurSingleResourceResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateTravelRequestAllocationTool: InternalToolConfig<
  UpdateTravelRequestAllocationParams,
  SapConcurResponse
> = {
  id: 'sap_concur_update_travel_request_allocation',
  name: 'SAP Concur Update Travel Request Allocation',
  description:
    'Update an allocation on a travel request (PUT /travelrequest/v4/requests/{requestUuid}/allocations/{allocationUuid}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    requestUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Travel request UUID',
    },
    allocationUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Allocation UUID to update',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. When omitted with a company token, the default system user is used.',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Allocation fields to update, e.g. { "percentage": 70, "custom2": { "value": "test123" } }',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/allocations/${safeUrlPathSegment(params.allocationUuid, 'allocationUuid')}`,
      method: 'PUT',
      body: params.body,
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurSingleResourceResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Updated allocation',
      properties: travelRequestAllocationOutputProperties,
    },
  },
}
