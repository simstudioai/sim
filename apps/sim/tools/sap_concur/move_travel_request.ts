import { travelRequestOutputProperties } from '@/tools/sap_concur/outputs'
import type { MoveTravelRequestParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const moveTravelRequestTool: InternalToolConfig<MoveTravelRequestParams, SapConcurResponse> =
  {
    id: 'sap_concur_move_travel_request',
    name: 'SAP Concur Move Travel Request',
    description:
      'Move a travel request through workflow (POST /travelrequest/v4/requests/{requestUuid}/{action}). Valid actions: submit, recall, cancel, approve, sendback, close, reopen.',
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
      action: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          "Workflow action. Traveler: submit, recall, cancel, close, reopen. Approver, processor, or TMC agent: approve, sendback. The actions available right now are listed in the request's operations.",
      },
      userId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Concur user UUID performing the transition. Required with a company token for traveler and non-traveler actions (not for external-system validation); omitting it returns 400 missingRequiredParam. For non-traveler actions without it, the audit trail shows "System, Concur".',
      },
      companyID: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Company UUID, sent as the documented companyID query parameter (distinct from the companyUuid auth field)',
      },
      comment: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Comment sent as a query parameter. Only applies to the sendback action; visible wherever request comments are shown.',
      },
      body: {
        type: 'json',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Optional payload. Only the sendback action accepts one: { "comment": "..." }. Every other action takes no payload.',
      },
    },
    operation: {
      input: (params) => {
        const action = safeUrlPathSegment(params.action, 'action')
        const body = typeof params.body === 'string' ? params.body.trim() || undefined : params.body
        return {
          ...baseSapConcurInput(params),
          path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/${action}`,
          method: 'POST',
          ...(body === undefined ? {} : { body }),
          query: buildListQuery({
            userId: params.userId?.trim(),
            companyID: params.companyID?.trim(),
            comment: params.comment?.trim(),
          }),
        }
      },
    },
    transformResponse: transformSapConcurResponse,
    outputs: {
      status: { type: 'number', description: 'HTTP status code returned by Concur' },
      data: {
        type: 'json',
        description: 'Travel request after the workflow transition',
        properties: travelRequestOutputProperties,
      },
    },
  }
