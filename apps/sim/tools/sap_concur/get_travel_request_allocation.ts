import { travelRequestAllocationOutputProperties } from '@/tools/sap_concur/outputs'
import type { GetTravelRequestAllocationParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurSingleResourceResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getTravelRequestAllocationTool: InternalToolConfig<
  GetTravelRequestAllocationParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_travel_request_allocation',
  name: 'SAP Concur Get Travel Request Allocation',
  description:
    'Get an allocation on a travel request (GET /travelrequest/v4/requests/{requestUuid}/allocations/{allocationUuid}).',
  version: '1.0.0',
  effect: 'read',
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
      description: 'Allocation UUID (allocationId on an expected expense allocation)',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. When omitted with a company token, the default system user is used.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/allocations/${safeUrlPathSegment(params.allocationUuid, 'allocationUuid')}`,
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurSingleResourceResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Allocation',
      properties: travelRequestAllocationOutputProperties,
    },
  },
}
