import type { ListTravelRequestPoliciesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listTravelRequestPoliciesTool: InternalToolConfig<
  ListTravelRequestPoliciesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_travel_request_policies',
  name: 'SAP Concur List Travel Request Policies',
  description:
    'List the active request policies available to a user (GET /travelrequest/v4/userpolicies).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID whose request policies to list. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: '/travelrequest/v4/userpolicies',
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Active request policies for the user',
      items: {
        type: 'json',
        properties: {
          id: {
            type: 'string',
            description: 'Request policy ID (use as policy.id when creating a request)',
            optional: true,
          },
          href: { type: 'string', description: 'Hyperlink to the policy', optional: true },
          name: { type: 'string', description: 'Policy name', optional: true },
          allowParticipants: {
            type: 'boolean',
            description: 'Whether the policy can add participants (a budget request policy)',
            optional: true,
          },
        },
      },
    },
  },
}
