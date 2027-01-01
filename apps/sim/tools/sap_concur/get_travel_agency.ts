import type { GetTravelAgencyParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getTravelAgencyTool: InternalToolConfig<GetTravelAgencyParams, SapConcurResponse> = {
  id: 'sap_concur_get_travel_agency',
  name: 'SAP Concur Get Travel Agency',
  description:
    'Get a travel agency office configured for Concur Request (GET /travelrequest/v4/travelagencies/{agencyUuid}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    agencyUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Travel agency UUID (travelAgency.id on a travel request)',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/travelagencies/${safeUrlPathSegment(params.agencyUuid, 'agencyUuid')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Travel agency',
      properties: {
        id: { type: 'string', description: 'Travel agency ID', optional: true },
        href: { type: 'string', description: 'Hyperlink to the travel agency', optional: true },
        name: { type: 'string', description: 'Travel agency office name', optional: true },
        emailAddress: {
          type: 'string',
          description: 'Travel agency email address',
          optional: true,
        },
        proposalType: { type: 'string', description: 'Proposal type (e.g., API)', optional: true },
        customerAccountCode: {
          type: 'string',
          description: 'Customer account code (only for AEBT or API proposal types)',
          optional: true,
        },
        customerAccountName: {
          type: 'string',
          description: 'Customer account name (only for AEBT or API proposal types)',
          optional: true,
        },
      },
    },
  },
}
