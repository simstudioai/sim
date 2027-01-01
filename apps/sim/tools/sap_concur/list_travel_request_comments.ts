import { travelRequestCommentOutputProperties } from '@/tools/sap_concur/outputs'
import type { ListTravelRequestCommentsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listTravelRequestCommentsTool: InternalToolConfig<
  ListTravelRequestCommentsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_travel_request_comments',
  name: 'SAP Concur List Travel Request Comments',
  description:
    'List comments on a travel request (GET /travelrequest/v4/requests/{requestUuid}/comments).',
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
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/comments`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Comments on the travel request',
      items: { type: 'json', properties: travelRequestCommentOutputProperties },
    },
  },
}
