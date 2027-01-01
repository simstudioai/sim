import type { DeleteTravelRequestParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteTravelRequestTool: InternalToolConfig<
  DeleteTravelRequestParams,
  SapConcurResponse
> = {
  id: 'sap_concur_delete_travel_request',
  name: 'SAP Concur Delete Travel Request',
  description: 'Delete a travel request (DELETE /travelrequest/v4/requests/{requestUuid}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    requestUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Travel request UUID to delete',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the deletion. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}`,
      method: 'DELETE',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'boolean',
      description: 'Concur delete response body: true on 200 OK',
    },
  },
}
