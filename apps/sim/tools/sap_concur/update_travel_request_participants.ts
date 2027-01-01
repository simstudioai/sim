import type {
  SapConcurResponse,
  UpdateTravelRequestParticipantsParams,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateTravelRequestParticipantsTool: InternalToolConfig<
  UpdateTravelRequestParticipantsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_update_travel_request_participants',
  name: 'SAP Concur Update Travel Request Participants',
  description:
    'Add or remove participants of a budget request (PATCH /travelrequest/v4/requests/{requestUuid}/participants).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    requestUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Budget request UUID',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Participants to add or remove: { "value": [{ "id": "<user UUID>" }, { "id": "<user UUID>", "@deleted": true }] }. Entries without "@deleted": true are added.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/participants`,
      method: 'PATCH',
      contentType: 'application/merge-patch+json',
      body: params.body,
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Empty on success (204 No Content)',
      optional: true,
      nullable: true,
    },
  },
}
