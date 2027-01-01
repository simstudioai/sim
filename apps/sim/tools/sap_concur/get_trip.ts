import type { GetTripParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getTripTool: InternalToolConfig<GetTripParams, SapConcurResponse> = {
  id: 'sap_concur_get_trip',
  name: 'SAP Concur Get Trip (Trips v5)',
  description:
    'Get the full Trips v5 record for a trip UUID, including bookings, traveler, schedule, and pricing (GET /travel/v5/trips/{tripID}). Requires a company-level token; fields are filtered by the granted travel.trip.* scopes.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    tripUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Trip UUID (Trips v5 identifier). This is not the encrypted TripId returned by the Trips v1.1 list',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travel/v5/trips/${safeUrlPathSegment(params.tripUuid, 'tripUuid')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Trips v5 trip record. Empty or scope-restricted fields are omitted',
      properties: {
        id: { type: 'string', description: 'Trip UUID', optional: true },
        name: { type: 'string', description: 'Trip name', optional: true },
        description: { type: 'string', description: 'Trip description', optional: true },
        status: { type: 'string', description: 'Current trip state', optional: true },
        userUUID: { type: 'string', description: 'UUID of the traveler', optional: true },
        companyUUID: {
          type: 'string',
          description: 'UUID of the company the traveler belongs to',
          optional: true,
        },
        isGuestTrip: {
          type: 'boolean',
          description: 'Whether the trip was booked for a guest traveler',
          optional: true,
        },
        primaryPnrRecordLocator: {
          type: 'string',
          description: 'Primary GDS record locator',
          optional: true,
        },
        tripSource: {
          type: 'string',
          description: 'External source system that created the trip (e.g. EGENCIA)',
          optional: true,
        },
        tripCurrency: {
          type: 'string',
          description: 'ISO 4217 trip currency code',
          optional: true,
        },
        estimatedTotalTripCost: {
          type: 'number',
          description: 'Estimated total trip cost in the trip currency',
          optional: true,
        },
        requestUUID: {
          type: 'string',
          description: 'ID of the originating travel request, if any',
          optional: true,
        },
        meetingUUID: { type: 'string', description: 'UUID of the linked meeting', optional: true },
        partnerName: {
          type: 'string',
          description: 'Display name of the meeting partner',
          optional: true,
        },
        ruleClassUUID: { type: 'string', description: 'UUID of the rule class', optional: true },
        travelConfigurationUUID: {
          type: 'string',
          description: 'UUID of the travel configuration',
          optional: true,
        },
        userHoldDeadline: {
          type: 'string',
          description: 'Deadline for user hold release',
          optional: true,
        },
        schedule: {
          type: 'json',
          description: 'Trip schedule',
          optional: true,
          properties: {
            startDate: {
              type: 'json',
              description: 'Trip start (local, utc)',
              optional: true,
              properties: {
                local: { type: 'string', description: 'Local date and time', optional: true },
                utc: { type: 'string', description: 'UTC date and time', optional: true },
              },
            },
            endDate: {
              type: 'json',
              description: 'Trip end (local, utc)',
              optional: true,
              properties: {
                local: { type: 'string', description: 'Local date and time', optional: true },
                utc: { type: 'string', description: 'UTC date and time', optional: true },
              },
            },
          },
        },
        bookings: {
          type: 'array',
          description:
            'Bookings. Each has id, sourceInfos, originInfo, and one of air, car, hotel, rail, or ground with the segment details',
          optional: true,
          items: { type: 'json' },
        },
        customFields: {
          type: 'array',
          description: 'Trip custom fields as { id, name, value }',
          optional: true,
          items: {
            type: 'json',
            properties: {
              id: { type: 'string', description: 'Custom field ID', optional: true },
              name: { type: 'string', description: 'Custom field name', optional: true },
              value: { type: 'string', description: 'Custom field value', optional: true },
            },
          },
        },
        meta: {
          type: 'json',
          description: 'Record metadata',
          optional: true,
          properties: {
            createdTime: { type: 'string', description: 'Creation time', optional: true },
            lastModifiedTime: {
              type: 'string',
              description: 'Last modified time',
              optional: true,
            },
            schemaVersion: { type: 'string', description: 'Schema version', optional: true },
          },
        },
      },
    },
  },
}
