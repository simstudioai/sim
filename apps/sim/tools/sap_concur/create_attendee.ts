import type { CreateAttendeeParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const createAttendeeTool: InternalToolConfig<CreateAttendeeParams, SapConcurResponse> = {
  id: 'sap_concur_create_attendee',
  name: 'SAP Concur Create Attendee',
  description:
    'Create an attendee (POST /v4/attendees). Concur rejects duplicates matching the attendee type duplicate-search fields, and NOSHOWS or SYSEMP types cannot be created.',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'UUID of the user who will own the attendee. Using it requires the Web Services Administrator role (Professional) or Can Administer permission (Standard)',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Attendee to create. Required: attendeeTypeCode (max 8), lastName (max 132). Optional: firstName (max 50), middleInitial (1), suffix (max 32), title (max 32), company (max 150), externalId (max 48), currencyCode, custom1 to custom25 (strings). Example: { "attendeeTypeCode": "BUSGUEST", "firstName": "Olive", "lastName": "Tree", "company": "The Lumbermill Company", "externalId": "53457343" }',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: '/v4/attendees',
      method: 'POST',
      query: buildListQuery({ userId: params.userId?.trim() }),
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Created attendee reference',
      properties: {
        id: { type: 'string', description: 'New attendee UUID' },
        uri: { type: 'string', description: 'Attendee resource URI' },
      },
    },
  },
}
