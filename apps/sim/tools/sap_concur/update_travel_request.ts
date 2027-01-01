import { travelRequestOutputProperties } from '@/tools/sap_concur/outputs'
import type { SapConcurResponse, UpdateTravelRequestParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateTravelRequestTool: InternalToolConfig<
  UpdateTravelRequestParams,
  SapConcurResponse
> = {
  id: 'sap_concur_update_travel_request',
  name: 'SAP Concur Update Travel Request',
  description: 'Update a travel request (PUT /travelrequest/v4/requests/{requestUuid}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    requestUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Travel request UUID to update',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the update. Used only with a company token; when omitted the update is made as "Concur System".',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fields to update (partial update). Only comment, startDate, startTime, endDate, endTime, expensePolicy, name, businessPurpose, mainDestination, travelAgency, and custom1-custom20 are updated; other fields are ignored. Send null to clear a field. If an id is included it must match requestUuid.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}`,
      method: 'PUT',
      body: params.body,
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Updated travel request',
      properties: travelRequestOutputProperties,
    },
  },
}
