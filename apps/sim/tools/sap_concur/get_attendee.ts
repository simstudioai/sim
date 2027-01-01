import type { GetAttendeeParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  attendeesResponseOutputProperties,
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getAttendeeTool: InternalToolConfig<GetAttendeeParams, SapConcurResponse> = {
  id: 'sap_concur_get_attendee',
  name: 'SAP Concur Get Attendee',
  description:
    'Get an attendee by ID (GET /v4/attendees/{attendeeId}). The response wraps the attendee in an items array.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    attendeeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Attendee UUID',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'UUID of the user who owns the attendee. Using it requires the Web Services Administrator role (Professional) or Can Administer permission (Standard)',
    },
    versionNumber: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Attendee version to return (positive integer); defaults to the latest',
    },
    includeDeleted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Allow retrieving a deleted attendee',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/v4/attendees/${safeUrlPathSegment(params.attendeeId, 'attendeeId')}`,
      method: 'GET',
      query: buildListQuery({
        userId: params.userId,
        versionNumber: params.versionNumber,
        includeDeleted: params.includeDeleted,
      }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Attendee wrapped in an items array',
      properties: attendeesResponseOutputProperties,
    },
  },
}
