import { linkOutputProperties, travelRequestOutputProperties } from '@/tools/sap_concur/outputs'
import type { ListTravelRequestsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listTravelRequestsTool: InternalToolConfig<
  ListTravelRequestsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_travel_requests',
  name: 'SAP Concur List Travel Requests',
  description: 'List travel requests (GET /travelrequest/v4/requests).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    view: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'View filter: ALL, ACTIVE, ACTIVEAPPROVED, UNSUBMITTED, PENDING, VALIDATED, APPROVED, CANCELED, CLOSED, SUBMITTED, TOAPPROVE, PENDINGEBOOKING, PENDINGPROPOSAL, PROPOSALAPPROVED, or PROPOSALCANCELED. Defaults to ALL when omitted. The three TMC-agent views (PENDINGPROPOSAL, PROPOSALAPPROVED, PROPOSALCANCELED) require userId.',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Records per page (default 10, maximum 100; larger values are capped at 100)',
    },
    start: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Index of the first record to return (default 0)',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'For a traveler view, the UUID of the request owner. For an approver view, the UUID of the approver. Required for a TMC-agent view (PENDINGPROPOSAL, PROPOSALAPPROVED, PROPOSALCANCELED): the UUID of the TMC agent, whose profile must have the travel agency of the requests as default.',
    },
    approvedBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return requests approved before this UTC date-time (yyyy-MM-ddTHH:mm:ssZ) or date (yyyy-MM-dd, midnight)',
    },
    approvedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return requests approved after this UTC date-time (yyyy-MM-ddTHH:mm:ssZ) or date (yyyy-MM-dd, midnight)',
    },
    modifiedBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return requests whose header, expected expenses, segments, allocations, attendees, or comments were modified before this UTC date-time (yyyy-MM-ddTHH:mm:ssZ) or date (yyyy-MM-dd)',
    },
    modifiedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Return requests whose header, expected expenses, segments, allocations, attendees, or comments were modified after this UTC date-time (yyyy-MM-ddTHH:mm:ssZ) or date (yyyy-MM-dd)',
    },
    sortField: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort by: startDate, approvalStatus, or requestId (default startDate)',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order: ASC or DESC (default DESC)',
    },
  },
  operation: {
    input: (params) => {
      const parsedLimit = Number(params.limit)
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(parsedLimit, 100) : undefined
      return {
        ...baseSapConcurInput(params),
        path: '/travelrequest/v4/requests',
        method: 'GET',
        query: buildListQuery({
          view: params.view,
          limit,
          start: params.start,
          userId: params.userId?.trim(),
          approvedBefore: params.approvedBefore,
          approvedAfter: params.approvedAfter,
          modifiedBefore: params.modifiedBefore,
          modifiedAfter: params.modifiedAfter,
          sortField: params.sortField,
          sortOrder: params.sortOrder ? params.sortOrder.toUpperCase() : undefined,
        }),
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Page of travel requests',
      properties: {
        data: {
          type: 'array',
          description: 'Travel requests in the requested page',
          optional: true,
          items: { type: 'json', properties: travelRequestOutputProperties },
        },
        operations: {
          type: 'array',
          description: 'Links to the next, prev, first, and last pages',
          optional: true,
          items: { type: 'json', properties: linkOutputProperties },
        },
      },
    },
  },
}
