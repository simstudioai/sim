import type { ListAttendeeAssociationsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  reportResourcePath,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listAttendeeAssociationsTool: InternalToolConfig<
  ListAttendeeAssociationsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_attendee_associations',
  name: 'SAP Concur List Attendee Associations',
  description:
    'List attendees associated with an expense (GET /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/expenses/{expenseId}/attendees). Leave userId empty to read as the company (system user) via GET /expensereports/v4/reports/{reportId}/expenses/{expenseId}/attendees.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID. Omit to read with a company-level token through the system-user endpoint',
    },
    contextType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Access context: TRAVELER or PROXY. Required when userId is set',
    },
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID',
    },
    expenseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: reportResourcePath(
        params,
        `/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}/attendees`
      ),
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Attendees list payload',
      properties: {
        noShowAttendeeCount: {
          type: 'number',
          description: 'Number of unnamed/no-show attendees',
          optional: true,
        },
        expenseAttendeeList: {
          type: 'array',
          description: 'Attendees associated with the expense, including amounts',
          items: {
            type: 'json',
            properties: {
              attendeeId: { type: 'string', description: 'Unique identifier of the attendee' },
              transactionAmount: {
                type: 'json',
                description: 'Expense portion assigned to this attendee',
                properties: {
                  value: { type: 'number', description: 'Numeric amount' },
                  currencyCode: { type: 'string', description: 'ISO 4217 currency code' },
                },
              },
              approvedAmount: {
                type: 'json',
                description: 'Approved amount in report currency',
                properties: {
                  value: { type: 'number', description: 'Numeric amount' },
                  currencyCode: { type: 'string', description: 'ISO 4217 currency code' },
                },
              },
              isAmountUserEdited: {
                type: 'boolean',
                description: 'Whether the amount was manually edited',
                optional: true,
              },
              isTraveling: {
                type: 'boolean',
                description: 'Whether the attendee is traveling (affects tax calculations)',
                optional: true,
              },
              associatedAttendeeCount: {
                type: 'number',
                description: 'Total attendee count; greater than 1 indicates unnamed attendees',
                optional: true,
              },
              versionNumber: {
                type: 'number',
                description: 'Version number preserving previous attendee state',
                optional: true,
              },
              customData: {
                type: 'array',
                description: 'Custom field values for the association',
                optional: true,
                items: {
                  type: 'json',
                  properties: {
                    id: { type: 'string', description: 'Custom field identifier' },
                    value: {
                      type: 'string',
                      description: 'Custom field value (max 48 characters)',
                      optional: true,
                    },
                    isValid: {
                      type: 'boolean',
                      description: 'Whether the value passes validation',
                      optional: true,
                    },
                    listItemUrl: {
                      type: 'string',
                      description: 'HATEOAS link for list items',
                      optional: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
}
