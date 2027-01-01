import type { ListAttendeesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  attendeesResponseOutputProperties,
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listAttendeesTool: InternalToolConfig<ListAttendeesParams, SapConcurResponse> = {
  id: 'sap_concur_list_attendees',
  name: 'SAP Concur List Attendees',
  description:
    'List or look up attendees (GET /v4/attendees). Filter by attendee type, external IDs, owner, or fetch up to 10 attendees by ID. Pages with limit and offset.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    attendeeIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Up to 10 comma-separated attendee UUIDs to fetch by ID (sent as the id query parameter)',
    },
    attendeeTypeCode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return attendees of this attendee type code (e.g. BUSGUEST)',
    },
    externalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return attendees with these external IDs (up to 10, comma-separated)',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'UUID of the user who owns the attendee. Using it requires the Web Services Administrator role (Professional) or Can Administer permission (Standard)',
    },
    includeDeleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include deleted attendees. Only applies when fetching by attendeeIds',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of records to return (default 25, max 100)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Starting point of the next page of results',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: '/v4/attendees',
      method: 'GET',
      query: buildListQuery({
        id: params.attendeeIds,
        attendeeTypeCode: params.attendeeTypeCode,
        externalId: params.externalId,
        userId: params.userId,
        includeDeleted: params.includeDeleted,
        limit: params.limit,
        offset: params.offset,
      }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Attendees page',
      properties: attendeesResponseOutputProperties,
    },
  },
}
