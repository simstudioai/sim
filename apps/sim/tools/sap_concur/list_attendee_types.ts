import type { ListAttendeeTypesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listAttendeeTypesTool: InternalToolConfig<ListAttendeeTypesParams, SapConcurResponse> =
  {
    id: 'sap_concur_list_attendee_types',
    name: 'SAP Concur List Attendee Types',
    description:
      'List every attendee type and its configuration (GET /v4/attendeetypes). Requires a company-level access token with the attendee.admin.read scope.',
    version: '1.0.0',
    effect: 'read',
    params: {
      ...SAP_CONCUR_AUTH_PARAMS,
    },
    operation: {
      input: (params) => ({
        ...baseSapConcurInput(params),
        path: '/v4/attendeetypes',
        method: 'GET',
      }),
    },
    transformResponse: transformSapConcurResponse,
    outputs: {
      status: { type: 'number', description: 'HTTP status code returned by Concur' },
      data: {
        type: 'array',
        description: 'Attendee types',
        items: {
          type: 'json',
          properties: {
            id: { type: 'string', description: 'Attendee type UUID' },
            code: { type: 'string', description: 'Attendee type code (e.g. BUSGUEST)' },
            name: { type: 'string', description: 'Attendee type name' },
            form: {
              type: 'json',
              description: 'Attendee form for this type',
              properties: {
                id: { type: 'string', description: 'Form UUID' },
                name: { type: 'string', description: 'Form name' },
              },
            },
            duplicateSearchFields: {
              type: 'array',
              description: 'Field IDs used to detect duplicate attendees',
              items: { type: 'string' },
            },
            isPublic: {
              type: 'boolean',
              description: 'Whether attendees of this type are visible to all users',
            },
            isActive: { type: 'boolean', description: 'Whether the type is active' },
            isDeleted: { type: 'boolean', description: 'Whether the type is deleted' },
            permitAdds: {
              type: 'boolean',
              description: 'Whether users may add attendees of this type',
            },
            allowManuallyEnteredAttendees: {
              type: 'boolean',
              description: 'Whether users may add attendees of this type manually',
            },
            allowAttendeeCountEditing: {
              type: 'boolean',
              description: 'Whether users may edit the attendee count',
            },
            searchPreference: {
              type: 'string',
              description: 'DS (default simple), DA (default advanced), or AO (advanced only)',
            },
            systemRecord: { type: 'boolean', description: 'Whether the type is a system record' },
            externalConnectorId: {
              type: 'string',
              description: 'External connector data source ID, when configured',
              optional: true,
            },
          },
        },
      },
    },
  }
