import type { SapConcurResponse, UpdateAttendeeParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateAttendeeTool: InternalToolConfig<UpdateAttendeeParams, SapConcurResponse> = {
  id: 'sap_concur_update_attendee',
  name: 'SAP Concur Update Attendee',
  description:
    'Update an attendee (PUT /v4/attendees/{attendeeId}). Only the fields sent are changed. NOSHOWS and SYSEMP attendees cannot be updated.',
  version: '1.0.0',
  effect: 'write',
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
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fields to change: firstName, lastName, middleInitial, suffix, title, company, externalId, custom1 to custom25 (strings). Example: { "lastName": "Timber", "company": "The Lumbermill Company" }',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/v4/attendees/${safeUrlPathSegment(params.attendeeId, 'attendeeId')}`,
      method: 'PUT',
      query: buildListQuery({ userId: params.userId?.trim() }),
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Empty body on success (HTTP 204 No Content)',
      optional: true,
    },
  },
}
