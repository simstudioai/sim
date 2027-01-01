import { resourceLinkOutputProperties } from '@/tools/sap_concur/outputs'
import type {
  ListTravelRequestParticipantsParams,
  SapConcurResponse,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listTravelRequestParticipantsTool: InternalToolConfig<
  ListTravelRequestParticipantsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_travel_request_participants',
  name: 'SAP Concur List Travel Request Participants',
  description:
    'List the participants of a budget request and their child requests (GET /travelrequest/v4/requests/{requestUuid}/participants).',
  version: '1.0.0',
  effect: 'read',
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
        'Concur user UUID performing the action. When omitted with a company token, the default system user is used.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/participants`,
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Participants of the budget request',
      items: {
        type: 'json',
        properties: {
          participant: {
            type: 'json',
            description: 'Participant user',
            optional: true,
            properties: resourceLinkOutputProperties,
          },
          requests: {
            type: 'array',
            description: "Links to the participant's child requests of this budget request",
            optional: true,
            items: { type: 'json', properties: resourceLinkOutputProperties },
          },
        },
      },
    },
  },
}
