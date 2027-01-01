import { travelRequestOutputProperties } from '@/tools/sap_concur/outputs'
import type { CreateTravelRequestParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const createTravelRequestTool: InternalToolConfig<
  CreateTravelRequestParams,
  SapConcurResponse
> = {
  id: 'sap_concur_create_travel_request',
  name: 'SAP Concur Create Travel Request',
  description: 'Create a travel request (POST /travelrequest/v4/requests).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID of the request owner, shown in the audit trail. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Travel request payload (Request schema; an id field is not allowed). Common fields: policy ({ id }, the request policy), name, businessPurpose, comment, startDate/endDate (YYYY-MM-DD), startTime/endTime (HH:mm), mainDestination ({ city, countryCode, countrySubDivisionCode, name }), travelAgency ({ id }), parentRequestId (to create a child of a budget request), and custom1-custom20 ({ value }; for list fields the value is the list item ID).',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: '/travelrequest/v4/requests',
      method: 'POST',
      body: params.body,
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Created travel request',
      properties: travelRequestOutputProperties,
    },
  },
}
