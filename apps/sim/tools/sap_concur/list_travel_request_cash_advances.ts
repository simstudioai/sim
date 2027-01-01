import { resourceLinkOutputProperties } from '@/tools/sap_concur/outputs'
import type {
  ListTravelRequestCashAdvancesParams,
  SapConcurResponse,
} from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listTravelRequestCashAdvancesTool: InternalToolConfig<
  ListTravelRequestCashAdvancesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_travel_request_cash_advances',
  name: 'SAP Concur List Travel Request Cash Advances',
  description:
    'List links to the cash advances assigned to a travel request (GET /travelrequest/v4/requests/{requestUuid}/cashadvances).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    requestUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Travel request UUID',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/cashadvances`,
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description:
        'Links to the cash advances; the id is the cashAdvanceUuid for Get Request Cash Advance',
      items: { type: 'json', properties: resourceLinkOutputProperties },
    },
  },
}
